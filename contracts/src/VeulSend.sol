// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

/// @notice The part of Uniswap's Permit2 (SignatureTransfer) used here. Deployed at the canonical address on
/// Robinhood Chain: 0x000000000022D473030F116dDEE9F6B43aC78BA3.
interface ISignatureTransfer {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitBatchTransferFrom {
        TokenPermissions[] permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    function permitWitnessTransferFrom(
        PermitBatchTransferFrom calldata permit,
        SignatureTransferDetails[] calldata transferDetails,
        address owner,
        bytes32 witness,
        string calldata witnessTypeString,
        bytes calldata signature
    ) external;

    function nonceBitmap(address owner, uint256 wordPos) external view returns (uint256);

    // solhint-disable-next-line func-name-mixedcase
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @title VeulSend
/// @notice Send stock tokens with a link. The sender signs one Permit2 message off-chain (no transaction, no gas)
/// that lets *this contract* move `amount` (+ `fee`) of one token out of their wallet, once, before `deadline`, to
/// whoever can sign with a throwaway *claim key*. The claim key's private half travels in the link; its address is
/// the Permit2 *witness*, so the sender's signature is only valid together with that key.
///
/// To claim, the link holder signs (recipient) with the claim key, and anyone (Veul's relayer, so the recipient
/// pays no gas) submits both signatures. Permit2 then moves the tokens straight from the sender to the recipient,
/// and the fee straight to `feeRecipient`.
///
/// Safety properties:
/// - The contract holds no tokens, no ETH and no state. There is no owner, no pause and no upgrade.
///   Nothing can be stuck here or taken from here; an issuer blocklist on this address blocks nothing either,
///   because tokens never pass through it (Permit2 is the spender and the token's `msg.sender`).
/// - Each gift can be claimed once: Permit2 burns the sender's unordered nonce on use.
/// - Only the claim key decides the recipient. The key's signature covers the recipient, the sender, the nonce,
///   the chain and this contract, so a claim seen in flight cannot be redirected or replayed elsewhere.
/// - Changing anything the sender signed (token, amounts, nonce, deadline, claim key) breaks the Permit2 signature.
///   The amounts sent are exactly the signed amounts.
/// - The sender can cancel before a claim by burning the nonce in Permit2 (`invalidateUnorderedNonces`).
///   An unclaimed gift needs no refund: the tokens never left the sender.
///
/// Not enforced here (by design, see docs/send-by-link-plan.md): who may claim (geo checks run in Veul's relayer;
/// someone holding the link could call this contract directly), and whether the sender still holds the tokens
/// (if not, the claim reverts and can be retried later).
contract VeulSend {
    // ----------------------------------------------------------------------------------------------------------------
    // Types and constants
    // ----------------------------------------------------------------------------------------------------------------

    /// @notice Everything the sender signed, as the link carries it.
    /// @param sender Wallet the tokens come from (the Permit2 signer).
    /// @param token Stock token (or any ERC-20) being sent.
    /// @param amount What the recipient gets, in token base units.
    /// @param fee What Veul's fee wallet gets, in the same token. Zero during the free launch period.
    /// @param nonce Permit2 unordered nonce (random, picked by the sender's app).
    /// @param deadline Unix time after which the link no longer works.
    /// @param claimKey Address of the throwaway key whose private half is in the link.
    struct Gift {
        address sender;
        address token;
        uint256 amount;
        uint256 fee;
        uint256 nonce;
        uint256 deadline;
        address claimKey;
    }

    /// @notice The Permit2 witness: binds the sender's signature to one claim key.
    bytes32 public constant SEND_WITNESS_TYPEHASH = keccak256("SendWitness(address claimKey)");

    /// @notice Witness type string in the form Permit2 expects (referenced types in alphabetical order).
    string public constant WITNESS_TYPE_STRING =
        "SendWitness witness)SendWitness(address claimKey)TokenPermissions(address token,uint256 amount)";

    /// @notice What the claim key signs (EIP-712, domain below).
    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(address sender,uint256 nonce,address recipient)");

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("VeulSend");
    bytes32 private constant VERSION_HASH = keccak256("1");

    /// @dev Upper bound for `s` in a canonical secp256k1 signature (EIP-2).
    uint256 private constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    // ----------------------------------------------------------------------------------------------------------------
    // Immutable setup
    // ----------------------------------------------------------------------------------------------------------------

    /// @notice Uniswap Permit2.
    ISignatureTransfer public immutable permit2;
    /// @notice Where fees go (Veul's fee wallet). Fixed: a new wallet means a new contract.
    address public immutable feeRecipient;

    uint256 private immutable cachedChainId;
    bytes32 private immutable cachedDomainSeparator;

    // ----------------------------------------------------------------------------------------------------------------
    // Events and errors
    // ----------------------------------------------------------------------------------------------------------------

    event Claimed(
        address indexed sender,
        uint256 indexed nonce,
        address indexed recipient,
        address token,
        uint256 amount,
        uint256 fee
    );

    error ZeroAddress();
    error ZeroAmount();
    error NotAToken();
    error BadClaimSignature();

    constructor(ISignatureTransfer permit2_, address feeRecipient_) {
        if (address(permit2_) == address(0) || feeRecipient_ == address(0)) revert ZeroAddress();
        permit2 = permit2_;
        feeRecipient = feeRecipient_;
        cachedChainId = block.chainid;
        cachedDomainSeparator = _buildDomainSeparator();
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Claim
    // ----------------------------------------------------------------------------------------------------------------

    /// @notice Moves a gift from its sender to `recipient`. Anyone may submit it; only the claim key's signature
    /// decides where the tokens go.
    /// @param gift What the sender signed.
    /// @param senderSignature The sender's Permit2 signature (65 bytes, 64-byte compact, or EIP-1271 for contract
    /// wallets; Permit2 checks it).
    /// @param recipient Where the tokens go.
    /// @param keySignature The claim key's EIP-712 signature over `Claim(sender, nonce, recipient)` (65 bytes).
    function claim(Gift calldata gift, bytes calldata senderSignature, address recipient, bytes calldata keySignature)
        external
    {
        // A zero claim key would match the zero address `_recover` returns for any invalid signature.
        if (recipient == address(0) || gift.claimKey == address(0)) revert ZeroAddress();
        if (gift.amount == 0) revert ZeroAmount();
        // Permit2's transfer helper treats a call to an address without code as a success, which would burn the
        // nonce and emit a Claimed event while moving nothing. Indexers must still filter Claimed by known tokens.
        if (gift.token.code.length == 0) revert NotAToken();
        if (_recover(claimDigest(gift.sender, gift.nonce, recipient), keySignature) != gift.claimKey) {
            revert BadClaimSignature();
        }

        (ISignatureTransfer.PermitBatchTransferFrom memory permit, ISignatureTransfer.SignatureTransferDetails[] memory details) =
            _transferPlan(gift, recipient);

        // Reverts if the signature, deadline or nonce is wrong, or if the sender lacks the tokens or the allowance.
        permit2.permitWitnessTransferFrom(
            permit, details, gift.sender, witnessHash(gift.claimKey), WITNESS_TYPE_STRING, senderSignature
        );

        emit Claimed(gift.sender, gift.nonce, recipient, gift.token, gift.amount, gift.fee);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Views (also used by the app to build and check links)
    // ----------------------------------------------------------------------------------------------------------------

    /// @notice The EIP-712 digest the claim key signs.
    function claimDigest(address sender, uint256 nonce, address recipient) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(CLAIM_TYPEHASH, sender, nonce, recipient));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    /// @notice The Permit2 witness for a claim key.
    function witnessHash(address claimKey) public pure returns (bytes32) {
        return keccak256(abi.encode(SEND_WITNESS_TYPEHASH, claimKey));
    }

    /// @notice The Permit2 digest the sender signs for `gift` (for app-side checks; wallets build it from the typed
    /// data themselves). One permitted entry when `fee` is zero, two (gift, then fee) otherwise.
    function permitDigest(Gift calldata gift) external view returns (bytes32) {
        bytes32 tokenPermissionsTypehash = keccak256("TokenPermissions(address token,uint256 amount)");
        bytes32 typehash = keccak256(
            abi.encodePacked(
                "PermitBatchWitnessTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,",
                WITNESS_TYPE_STRING
            )
        );
        bytes32 permittedHash = gift.fee == 0
            ? keccak256(abi.encodePacked(keccak256(abi.encode(tokenPermissionsTypehash, gift.token, gift.amount))))
            : keccak256(
                abi.encodePacked(
                    keccak256(abi.encode(tokenPermissionsTypehash, gift.token, gift.amount)),
                    keccak256(abi.encode(tokenPermissionsTypehash, gift.token, gift.fee))
                )
            );
        bytes32 structHash =
            keccak256(abi.encode(typehash, permittedHash, address(this), gift.nonce, gift.deadline, witnessHash(gift.claimKey)));
        return keccak256(abi.encodePacked("\x19\x01", permit2.DOMAIN_SEPARATOR(), structHash));
    }

    /// @notice True once the sender's nonce is used, by a claim or a cancel.
    function isNonceUsed(address sender, uint256 nonce) external view returns (bool) {
        uint256 bitmap = permit2.nonceBitmap(sender, nonce >> 8);
        return bitmap & (1 << (nonce & 0xff)) != 0;
    }

    /// @notice EIP-712 domain separator for claim-key signatures. Rebuilt if the chain id ever changes (a fork).
    function domainSeparator() public view returns (bytes32) {
        return block.chainid == cachedChainId ? cachedDomainSeparator : _buildDomainSeparator();
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Internals
    // ----------------------------------------------------------------------------------------------------------------

    /// @dev The Permit2 request: exactly the signed amounts, to the recipient and (if any fee) to `feeRecipient`.
    function _transferPlan(Gift calldata gift, address recipient)
        private
        view
        returns (
            ISignatureTransfer.PermitBatchTransferFrom memory permit,
            ISignatureTransfer.SignatureTransferDetails[] memory details
        )
    {
        uint256 entries = gift.fee == 0 ? 1 : 2;
        permit.permitted = new ISignatureTransfer.TokenPermissions[](entries);
        details = new ISignatureTransfer.SignatureTransferDetails[](entries);
        permit.nonce = gift.nonce;
        permit.deadline = gift.deadline;

        permit.permitted[0] = ISignatureTransfer.TokenPermissions({token: gift.token, amount: gift.amount});
        details[0] = ISignatureTransfer.SignatureTransferDetails({to: recipient, requestedAmount: gift.amount});
        if (entries == 2) {
            permit.permitted[1] = ISignatureTransfer.TokenPermissions({token: gift.token, amount: gift.fee});
            details[1] = ISignatureTransfer.SignatureTransferDetails({to: feeRecipient, requestedAmount: gift.fee});
        }
    }

    function _buildDomainSeparator() private view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    /// @dev ecrecover for a 65-byte (r, s, v) signature; rejects malleable (high-s) and malformed signatures.
    /// Returns address(0) on failure, which never equals a real claim key.
    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_ORDER || (v != 27 && v != 28)) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
