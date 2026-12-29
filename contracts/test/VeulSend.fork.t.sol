// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ISignatureTransfer, VeulSend} from "../src/VeulSend.sol";

interface IStockToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function paused() external view returns (bool);
}

/// Gifts on a fork of Robinhood Chain mainnet: the deployed Permit2 and the real NVDA and SPY stock tokens, whose
/// transfers go through the issuer's pause and blocklist checks.
/// Run: RH_RPC_URL=<robinhood chain rpc> forge test --match-contract VeulSendFork
contract VeulSendForkTest is Test {
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant NVDA_POOL = 0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3; // holds NVDA; used as a faucet
    address constant SPY = 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C;

    VeulSend send;
    address feeWallet = makeAddr("feeWallet");
    address relayer = makeAddr("relayer");
    // Keys unique to this test: well-known test keys (0xA11CE...) have EIP-7702 code on mainnet, which sends Permit2
    // down the EIP-1271 path.
    uint256 senderPk = uint256(keccak256("veul-send fork sender"));
    uint256 keyPk = uint256(keccak256("veul-send fork claim key"));
    address sender;

    function setUp() public {
        string memory rpc = vm.envOr("RH_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        send = new VeulSend(ISignatureTransfer(PERMIT2), feeWallet);
        sender = vm.addr(senderPk);
        vm.prank(NVDA_POOL);
        IStockToken(NVDA).transfer(sender, 1e18);
        vm.prank(sender);
        IStockToken(NVDA).approve(PERMIT2, type(uint256).max);
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _gift(address token, uint256 amount, uint256 fee, uint256 nonce) internal view returns (VeulSend.Gift memory) {
        return VeulSend.Gift({
            sender: sender,
            token: token,
            amount: amount,
            fee: fee,
            nonce: nonce,
            deadline: block.timestamp + 7 days,
            claimKey: vm.addr(keyPk)
        });
    }

    function test_fork_nvdaGiftToBrandNewWallet() public {
        assertFalse(IStockToken(NVDA).paused());
        address recipient = vm.addr(uint256(keccak256("fresh recipient")));
        VeulSend.Gift memory g = _gift(NVDA, 0.11e18, 0, uint256(keccak256("nonce-1")));
        bytes memory senderSig = _sign(senderPk, send.permitDigest(g));
        bytes memory keySig = _sign(keyPk, send.claimDigest(g.sender, g.nonce, recipient));

        vm.prank(relayer);
        uint256 gasBefore = gasleft();
        send.claim(g, senderSig, recipient, keySig);
        emit log_named_uint("claim gas (no fee)", gasBefore - gasleft());

        assertEq(IStockToken(NVDA).balanceOf(recipient), 0.11e18);
        assertEq(IStockToken(NVDA).balanceOf(sender), 1e18 - 0.11e18);
        assertTrue(send.isNonceUsed(sender, g.nonce));
    }

    function test_fork_nvdaGiftWithFee() public {
        address recipient = makeAddr("recipient");
        VeulSend.Gift memory g = _gift(NVDA, 0.1e18, 0.0005e18, uint256(keccak256("nonce-2")));
        bytes memory senderSig = _sign(senderPk, send.permitDigest(g));
        bytes memory keySig = _sign(keyPk, send.claimDigest(g.sender, g.nonce, recipient));

        uint256 gasBefore = gasleft();
        send.claim(g, senderSig, recipient, keySig);
        emit log_named_uint("claim gas (with fee)", gasBefore - gasleft());

        assertEq(IStockToken(NVDA).balanceOf(recipient), 0.1e18);
        assertEq(IStockToken(NVDA).balanceOf(feeWallet), 0.0005e18);
        assertEq(IStockToken(NVDA).balanceOf(address(send)), 0);
    }

    function test_fork_withoutPermit2ApprovalFails() public {
        // A stock the sender never approved to Permit2: the claim reverts and nothing moves.
        address recipient = makeAddr("recipient");
        vm.prank(NVDA_POOL);
        IStockToken(NVDA).transfer(makeAddr("noApproval"), 1e18);
        VeulSend.Gift memory g = _gift(NVDA, 0.1e18, 0, 7);
        g.sender = makeAddr("noApproval");
        bytes memory keySig = _sign(keyPk, send.claimDigest(g.sender, g.nonce, recipient));
        vm.expectRevert();
        send.claim(g, hex"", recipient, keySig);
    }

    function test_fork_spyGiftFailsWhenSenderHasNone() public {
        // The sender holds no SPY: a clean revert, nonce stays unused (the link works after a top-up).
        address recipient = makeAddr("recipient");
        vm.prank(sender);
        IStockToken(SPY).approve(PERMIT2, type(uint256).max);
        VeulSend.Gift memory g = _gift(SPY, 0.01e18, 0, uint256(keccak256("nonce-3")));
        bytes memory senderSig = _sign(senderPk, send.permitDigest(g));
        bytes memory keySig = _sign(keyPk, send.claimDigest(g.sender, g.nonce, recipient));
        vm.expectRevert();
        send.claim(g, senderSig, recipient, keySig);
        assertFalse(send.isNonceUsed(sender, g.nonce));
    }
}
