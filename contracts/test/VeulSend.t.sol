// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ISignatureTransfer, VeulSend} from "../src/VeulSend.sol";

/// @dev Plain ERC-20 with an issuer-style blocklist on the recipient, to stand in for a stock token.
contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setBlocked(address account, bool value) external {
        blocked[account] = value;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        return _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) private returns (bool) {
        require(!blocked[from] && !blocked[to], "blocked");
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

interface IPermit2Admin {
    function invalidateUnorderedNonces(uint256 wordPos, uint256 mask) external;
}

/// Unit tests against the real Permit2 runtime code (copied from Robinhood Chain into test/fixtures, MIT licensed),
/// etched at its canonical address with chain id 4663, so no RPC is needed.
/// Signatures are built here independently of VeulSend's own digest helpers.
contract VeulSendTest is Test {
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant CHAIN_ID = 4663;

    // Permit2 errors.
    bytes4 constant INVALID_SIGNER = bytes4(keccak256("InvalidSigner()"));
    bytes4 constant INVALID_NONCE = bytes4(keccak256("InvalidNonce()"));
    bytes4 constant SIGNATURE_EXPIRED = bytes4(keccak256("SignatureExpired(uint256)"));

    bytes32 constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    string constant WITNESS_TYPE =
        "SendWitness witness)SendWitness(address claimKey)TokenPermissions(address token,uint256 amount)";

    VeulSend send;
    MockToken token;
    address feeWallet = makeAddr("feeWallet");
    address relayer = makeAddr("relayer");
    address recipient = makeAddr("recipient");

    uint256 senderPk = 0xA11CE;
    uint256 keyPk = 0xC1A1;
    address sender;
    address claimKey;

    function setUp() public {
        vm.chainId(CHAIN_ID);
        vm.etch(PERMIT2, vm.parseBytes(vm.readFile("test/fixtures/permit2.runtime.hex")));
        send = new VeulSend(ISignatureTransfer(PERMIT2), feeWallet);
        token = new MockToken();
        sender = vm.addr(senderPk);
        claimKey = vm.addr(keyPk);
        token.mint(sender, 1_000e18);
        vm.prank(sender);
        token.approve(PERMIT2, type(uint256).max);
        vm.warp(1_800_000_000);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Helpers
    // ----------------------------------------------------------------------------------------------------------------

    function _gift(uint256 amount, uint256 fee) internal view returns (VeulSend.Gift memory) {
        return VeulSend.Gift({
            sender: sender,
            token: address(token),
            amount: amount,
            fee: fee,
            nonce: uint256(keccak256(abi.encode("nonce", amount, fee))),
            deadline: block.timestamp + 7 days,
            claimKey: claimKey
        });
    }

    /// Permit2 PermitBatchWitnessTransferFrom digest, built from the spec rather than from VeulSend.
    function _permitDigest(VeulSend.Gift memory g, address spender) internal view returns (bytes32) {
        bytes32 typehash = keccak256(
            abi.encodePacked(
                "PermitBatchWitnessTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,",
                WITNESS_TYPE
            )
        );
        bytes memory hashes = abi.encodePacked(keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, g.token, g.amount)));
        if (g.fee != 0) {
            hashes = abi.encodePacked(hashes, keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, g.token, g.fee)));
        }
        bytes32 witness = keccak256(abi.encode(keccak256("SendWitness(address claimKey)"), g.claimKey));
        bytes32 structHash = keccak256(abi.encode(typehash, keccak256(hashes), spender, g.nonce, g.deadline, witness));
        return keccak256(abi.encodePacked("\x19\x01", ISignatureTransfer(PERMIT2).DOMAIN_SEPARATOR(), structHash));
    }

    function _claimDigest(address verifying, address from, uint256 nonce, address to) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("VeulSend"),
                keccak256("1"),
                block.chainid,
                verifying
            )
        );
        bytes32 structHash =
            keccak256(abi.encode(keccak256("Claim(address sender,uint256 nonce,address recipient)"), from, nonce, to));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _senderSig(VeulSend.Gift memory g) internal view returns (bytes memory) {
        return _sign(senderPk, _permitDigest(g, address(send)));
    }

    function _keySig(VeulSend.Gift memory g, address to) internal view returns (bytes memory) {
        return _sign(keyPk, _claimDigest(address(send), g.sender, g.nonce, to));
    }

    function _claim(VeulSend.Gift memory g) internal {
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.prank(relayer);
        send.claim(g, senderSig, recipient, keySig);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Setup sanity
    // ----------------------------------------------------------------------------------------------------------------

    function test_etchedPermit2MatchesChain() public view {
        // Same value as DOMAIN_SEPARATOR() read from Robinhood Chain on 2026-12-28.
        assertEq(
            ISignatureTransfer(PERMIT2).DOMAIN_SEPARATOR(),
            0x448684463b1f7965c1ec7c249cee11520df24c07242efc2b20f6e54c85614fad
        );
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(VeulSend.ZeroAddress.selector);
        new VeulSend(ISignatureTransfer(address(0)), feeWallet);
        vm.expectRevert(VeulSend.ZeroAddress.selector);
        new VeulSend(ISignatureTransfer(PERMIT2), address(0));
    }

    function test_digestHelpersMatchSpec() public view {
        VeulSend.Gift memory g = _gift(5e18, 0);
        assertEq(send.permitDigest(g), _permitDigest(g, address(send)));
        g = _gift(5e18, 1e16);
        assertEq(send.permitDigest(g), _permitDigest(g, address(send)));
        assertEq(send.claimDigest(sender, 42, recipient), _claimDigest(address(send), sender, 42, recipient));
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Happy paths
    // ----------------------------------------------------------------------------------------------------------------

    function test_claimWithoutFee() public {
        VeulSend.Gift memory g = _gift(2e17, 0);
        vm.expectEmit(address(send));
        emit VeulSend.Claimed(sender, g.nonce, recipient, address(token), 2e17, 0);
        _claim(g);
        assertEq(token.balanceOf(recipient), 2e17);
        assertEq(token.balanceOf(feeWallet), 0);
        assertEq(token.balanceOf(sender), 1_000e18 - 2e17);
        assertEq(token.balanceOf(address(send)), 0);
        assertTrue(send.isNonceUsed(sender, g.nonce));
    }

    function test_claimWithFee() public {
        VeulSend.Gift memory g = _gift(2e17, 1e15);
        _claim(g);
        assertEq(token.balanceOf(recipient), 2e17);
        assertEq(token.balanceOf(feeWallet), 1e15);
        assertEq(token.balanceOf(sender), 1_000e18 - 2e17 - 1e15);
        assertEq(token.balanceOf(address(send)), 0);
    }

    function test_anyoneCanSubmitButRecipientIsFixedByKey() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.prank(makeAddr("stranger"));
        send.claim(g, senderSig, recipient, keySig);
        assertEq(token.balanceOf(recipient), 1e18);
    }

    function test_twoOpenGiftsFromOneSender() public {
        VeulSend.Gift memory a = _gift(1e18, 0);
        VeulSend.Gift memory b = _gift(3e18, 0);
        // Claim in reverse order: unordered nonces do not block each other.
        _claim(b);
        _claim(a);
        assertEq(token.balanceOf(recipient), 4e18);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Replay, cancel, expiry
    // ----------------------------------------------------------------------------------------------------------------

    function test_cannotClaimTwice() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        _claim(g);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_NONCE);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_senderCanCancel() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        vm.prank(sender);
        IPermit2Admin(PERMIT2).invalidateUnorderedNonces(g.nonce >> 8, 1 << (g.nonce & 0xff));
        assertTrue(send.isNonceUsed(sender, g.nonce));
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_NONCE);
        send.claim(g, senderSig, recipient, keySig);
        assertEq(token.balanceOf(sender), 1_000e18);
    }

    function test_expiredLinkFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.warp(g.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(SIGNATURE_EXPIRED, g.deadline));
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_claimWorksAtDeadline() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.warp(g.deadline);
        send.claim(g, senderSig, recipient, keySig);
        assertEq(token.balanceOf(recipient), 1e18);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Claim-key signature
    // ----------------------------------------------------------------------------------------------------------------

    function test_keySigForOtherRecipientFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, makeAddr("thief"), keySig);
    }

    function test_wrongKeyFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _sign(0xBAD, _claimDigest(address(send), g.sender, g.nonce, recipient));
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_keySigForOtherContractFails() public {
        VeulSend other = new VeulSend(ISignatureTransfer(PERMIT2), feeWallet);
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _sign(keyPk, _claimDigest(address(other), g.sender, g.nonce, recipient));
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_keySigForOtherChainFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.chainId(1);
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_highSKeySigRejected() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keyPk, _claimDigest(address(send), g.sender, g.nonce, recipient));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory flipped = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, recipient, flipped);
    }

    function test_shortKeySigRejected() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        vm.expectRevert(VeulSend.BadClaimSignature.selector);
        send.claim(g, senderSig, recipient, hex"1234");
    }

    function test_zeroClaimKeyRejected() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        g.claimKey = address(0);
        bytes memory senderSig = _senderSig(g); // a buggy app could get this signed
        vm.expectRevert(VeulSend.ZeroAddress.selector);
        send.claim(g, senderSig, recipient, hex"");
    }

    function test_zeroRecipientRejected() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, address(0));
        vm.expectRevert(VeulSend.ZeroAddress.selector);
        send.claim(g, senderSig, address(0), keySig);
    }

    function test_tokenWithoutCodeRejected() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        g.token = makeAddr("notAToken");
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(VeulSend.NotAToken.selector);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_zeroAmountRejected() public {
        VeulSend.Gift memory g = _gift(0, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(VeulSend.ZeroAmount.selector);
        send.claim(g, senderSig, recipient, keySig);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Tampering with what the sender signed
    // ----------------------------------------------------------------------------------------------------------------

    function test_raisedAmountFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        g.amount = 2e18;
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_addedFeeFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        g.fee = 1e16;
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_swappedTokenFails() public {
        MockToken other = new MockToken();
        other.mint(sender, 1_000e18);
        vm.prank(sender);
        other.approve(PERMIT2, type(uint256).max);
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        g.token = address(other);
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_substitutedClaimKeyFails() public {
        // Someone who sees the sender's signature cannot pair it with a key of their own.
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        uint256 attackerPk = 0xE11;
        g.claimKey = vm.addr(attackerPk);
        bytes memory keySig = _sign(attackerPk, _claimDigest(address(send), g.sender, g.nonce, recipient));
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_extendedDeadlineFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        g.deadline += 30 days;
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_signatureForOtherSpenderFails() public {
        // A permit signed for another contract (a different spender) does not work here.
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _sign(senderPk, _permitDigest(g, makeAddr("otherSpender")));
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
    }

    function test_claimInNameOfOtherSenderFails() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        address victim = makeAddr("victim");
        token.mint(victim, 10e18);
        vm.prank(victim);
        token.approve(PERMIT2, type(uint256).max);
        g.sender = victim;
        bytes memory keySig = _keySig(g, recipient);
        vm.expectRevert(INVALID_SIGNER);
        send.claim(g, senderSig, recipient, keySig);
        assertEq(token.balanceOf(victim), 10e18);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Token-side failures leave everything retryable
    // ----------------------------------------------------------------------------------------------------------------

    function test_senderMovedTokensThenToppedUp() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        vm.prank(sender);
        token.transfer(makeAddr("elsewhere"), 1_000e18);
        vm.expectRevert();
        send.claim(g, senderSig, recipient, keySig);
        assertFalse(send.isNonceUsed(sender, g.nonce));
        token.mint(sender, 1e18);
        send.claim(g, senderSig, recipient, keySig);
        assertEq(token.balanceOf(recipient), 1e18);
    }

    function test_blockedRecipientFailsAndStaysRetryable() public {
        VeulSend.Gift memory g = _gift(1e18, 0);
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, recipient);
        token.setBlocked(recipient, true);
        vm.expectRevert();
        send.claim(g, senderSig, recipient, keySig);
        assertFalse(send.isNonceUsed(sender, g.nonce));
    }

    function test_blockingThisContractBlocksNothing() public {
        // Tokens never pass through VeulSend, so an issuer block on its address has no effect.
        token.setBlocked(address(send), true);
        _claim(_gift(1e18, 1e15));
        assertEq(token.balanceOf(recipient), 1e18);
        assertEq(token.balanceOf(feeWallet), 1e15);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Fuzz
    // ----------------------------------------------------------------------------------------------------------------

    function testFuzz_claimMovesExactlySignedAmounts(uint96 amount, uint96 fee, uint256 nonce, address to) public {
        vm.assume(amount > 0);
        vm.assume(to != address(0) && to != sender && to != feeWallet && to != PERMIT2);
        token.mint(sender, uint256(amount) + fee);
        uint256 senderBefore = token.balanceOf(sender);
        VeulSend.Gift memory g = _gift(amount, fee);
        g.nonce = nonce;
        bytes memory senderSig = _senderSig(g);
        bytes memory keySig = _keySig(g, to);
        send.claim(g, senderSig, to, keySig);
        assertEq(token.balanceOf(to), amount);
        assertEq(token.balanceOf(feeWallet), fee);
        assertEq(token.balanceOf(sender), senderBefore - amount - fee);
        assertEq(token.balanceOf(address(send)), 0);
    }
}
