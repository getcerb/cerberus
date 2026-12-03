// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {CerberusLaunchpad, IMontraFactory, ICerberusVault} from "../src/CerberusLaunchpad.sol";
import {CerberusVault} from "vault/CerberusVault.sol";

interface IERC20 {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function totalSupply() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
}

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct ExactInputSingleParams {
    PoolKey poolKey;
    bool zeroForOne;
    uint128 amountIn;
    uint128 amountOutMinimum;
    bytes hookData;
}

/// Elysium fork (chain 99901): Montra's real launch factory and hook, a CerberusVault deployed by the test, signatures
/// from the browser signer (scripts/pq-cli.mjs via ffi).
///   forge test --match-contract CerberusLaunchpadForkTest      (ELYSIUM_RPC_URL / ELYSIUM_FORK_BLOCK override)
contract CerberusLaunchpadForkTest is Test {
    IMontraFactory constant FACTORY = IMontraFactory(0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15);
    IUniversalRouter constant UR = IUniversalRouter(0xA13f7611115752DEB2B13813BDDE16A5073e4b45);
    address constant MONTRA_HOOK = 0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC;
    uint256 constant TIER = 0; // Montra config 0: native HYPE quote, 1% fee
    bytes32 constant TOKEN_LAUNCHED =
        keccak256("TokenLaunched(address,address,bytes32,uint256,address,bool,uint256,int24,address,bool,uint256,uint256)");
    bytes32 constant SPLITTER_DEPLOYED = keccak256("FeeSplitterDeployed(bytes32,address,address[],uint16[])");

    string constant ENTROPY = "0x2222222222222222222222222222222222222222222222222222222222222222";
    string constant OTHER_ENTROPY = "0x3333333333333333333333333333333333333333333333333333333333333333";

    CerberusLaunchpad lp;
    CerberusVault vault;
    address creator = makeAddr("creator");
    address platform = makeAddr("platform");
    address trader = makeAddr("trader");
    bytes32 seed;
    bytes32 root;
    bytes32 id;

    function setUp() public {
        string memory rpc = vm.envOr("ELYSIUM_RPC_URL", string("https://rpc.montramarkets.xyz"));
        uint256 blk = vm.envOr("ELYSIUM_FORK_BLOCK", uint256(0));
        if (blk == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, blk);
        assertEq(block.chainid, 99901, "Elysium");
        vault = new CerberusVault();
        lp = new CerberusLaunchpad(FACTORY, ICerberusVault(address(vault)), platform, 5_000);
        (seed, root) = _identity(ENTROPY);
        id = lp.identityOf(seed, root);
        vm.deal(creator, 100 ether);
        vm.deal(trader, 100 ether);
    }

    // ---------------------------------------------------------------- helpers

    function _identity(string memory entropy) internal returns (bytes32 s, bytes32 r) {
        string[] memory cmd = new string[](4);
        cmd[0] = "node";
        cmd[1] = "../scripts/pq-cli.mjs";
        cmd[2] = "identity";
        cmd[3] = entropy;
        (s, r) = abi.decode(vm.ffi(cmd), (bytes32, bytes32));
    }

    function _sign(string memory entropy, uint32 leaf, bytes32 digest) internal returns (CerberusLaunchpad.PQSig memory) {
        string[] memory cmd = new string[](6);
        cmd[0] = "node";
        cmd[1] = "../scripts/pq-cli.mjs";
        cmd[2] = "sign";
        cmd[3] = entropy;
        cmd[4] = vm.toString(uint256(leaf));
        cmd[5] = vm.toString(digest);
        return abi.decode(vm.ffi(cmd), (CerberusLaunchpad.PQSig));
    }

    function _params(string memory name) internal view returns (CerberusLaunchpad.LaunchParams memory p) {
        p.name = name;
        p.symbol = "PQC";
        p.metadataURI = "https://example.invalid/coin.json";
        p.profile.logo = "https://example.invalid/logo.png";
        p.profile.description = "launched with a hash signature";
        p.profile.socials.website = "https://example.invalid";
        p.configId = TIER;
        p.devTo = creator;
        p.feeTo = creator;
    }

    function _launch(CerberusLaunchpad.LaunchParams memory p, uint32 leaf, uint256 value) internal returns (address token) {
        p.devBuy = value;
        bytes32 d = this.digestOf(id, leaf, creator, p);
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, leaf, d);
        vm.prank(creator);
        token = lp.launch{value: value}(p, s);
    }

    /// external so the memory params become calldata for launchDigest
    function digestOf(bytes32 i, uint32 leaf, address c, CerberusLaunchpad.LaunchParams calldata p)
        external
        view
        returns (bytes32)
    {
        return lp.launchDigest(i, leaf, c, p);
    }

    function _buyRoute(address token) internal pure returns (bytes memory commands, bytes[] memory inputs) {
        bytes[] memory q = new bytes[](3);
        q[0] = abi.encode(address(0), uint256(1 << 255), false);
        q[1] = abi.encode(ExactInputSingleParams(PoolKey(address(0), token, 0x800000, 200, MONTRA_HOOK), true, 0, 0, ""));
        q[2] = abi.encode(token, uint256(0));
        commands = hex"10";
        inputs = new bytes[](1);
        inputs[0] = abi.encode(abi.encodePacked(uint8(0x0b), uint8(0x06), uint8(0x0f)), q);
    }

    // ---------------------------------------------------------------- launch

    function test_launchGoesThroughMontra_atThePredictedAddress() public {
        CerberusLaunchpad.LaunchParams memory p = _params("Post Quantum");
        address predicted = lp.tokenAddress(id, 7, TIER);
        assertEq(predicted.code.length, 0);
        vm.recordLogs();
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 7, this.digestOf(id, 7, creator, p));
        vm.prank(creator);
        uint256 g = gasleft();
        address token = lp.launch(p, s);
        emit log_named_uint("launch gas (no dev buy, local fork: no L1 data component)", g - gasleft());
        assertEq(token, predicted, "Montra's own address prediction");

        // Montra's factory logged the launch, with this contract as the creator and the native coin as quote
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        bytes32 poolId;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(FACTORY) && logs[i].topics[0] == TOKEN_LAUNCHED) {
                seen = true;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), address(lp), "Montra's creator = the launchpad");
                poolId = logs[i].topics[3];
                (uint256 cfg, address quote,, uint256 supply) = abi.decode(_head(logs[i].data), (uint256, address, bool, uint256));
                assertEq(cfg, TIER);
                assertEq(quote, address(0), "paired in native HYPE");
                assertEq(supply, 1_000_000_000e18);
            }
        }
        assertTrue(seen, "TokenLaunched from Montra's factory");

        assertEq(IERC20(token).name(), "Post Quantum");
        assertEq(IERC20(token).symbol(), "PQC");
        assertApproxEqAbs(IERC20(token).totalSupply(), 1_000_000_000e18, 1e6, "1B, less Montra's rounding dust");
        assertEq(IERC20(token).balanceOf(address(lp)), 0);

        (bytes32 cid, address c, uint32 leaf, uint64 at, uint64 blk, bytes32 pid) = lp.coins(token);
        assertEq(cid, id);
        assertEq(c, creator);
        assertEq(leaf, 7);
        assertEq(at, block.timestamp);
        assertEq(blk, block.number, "no ArbSys on a local fork: falls back to block.number");
        assertEq(pid, poolId);
        assertEq(pid, keccak256(abi.encode(PoolKey(address(0), token, 0x800000, 200, MONTRA_HOOK))), "Montra's pool key");
        assertTrue(lp.isLeafUsed(id, 7));
        assertFalse(lp.isLeafUsed(id, 8));
        assertEq(lp.coinsCount(), 1);
        (uint64 firstSeen, uint32 launches) = lp.identities(id);
        assertEq(firstSeen, block.timestamp);
        assertEq(launches, 1);
    }

    function _head(bytes memory data) internal pure returns (bytes memory out) {
        out = new bytes(128);
        for (uint256 i; i < 128; ++i) out[i] = data[i];
    }

    function test_devBuyToWalletInTheSameTransaction() public {
        uint256 before = creator.balance;
        address token = _launch(_params("Dev Buy"), 1, 1 ether);
        uint256 got = IERC20(token).balanceOf(creator);
        emit log_named_uint("1 HYPE dev buy, % of supply x100", got * 10_000 / 1_000_000_000e18);
        assertGt(got, 0, "dev bag in the creator wallet");
        assertEq(IERC20(token).balanceOf(address(lp)), 0, "nothing left in the launchpad");
        assertEq(address(lp).balance, 0);
        assertEq(before - creator.balance, 1 ether, "exactly the dev buy left the wallet");
    }

    function test_devBuyIntoThePostQuantumVault() public {
        CerberusLaunchpad.LaunchParams memory p = _params("Vault Bag");
        p.devTo = address(0);
        p.devVault = keccak256("some account account");
        address token = _launch(p, 2, 0.5 ether);
        uint256 got = vault.balanceOf(p.devVault, token);
        assertGt(got, 0, "dev bag credited to the vault account");
        assertEq(IERC20(token).balanceOf(address(vault)), got);
        assertEq(IERC20(token).balanceOf(creator), 0);
        assertEq(IERC20(token).balanceOf(address(lp)), 0);
    }

    function test_devBuyMinimumIsEnforced() public {
        CerberusLaunchpad.LaunchParams memory p = _params("Min Out");
        p.minOut = 999_999_999e18;
        p.devBuy = 1 ether;
        bytes32 d = this.digestOf(id, 3, creator, p);
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 3, d);
        vm.prank(creator);
        vm.expectRevert();
        lp.launch{value: 1 ether}(p, s);
        assertFalse(lp.isLeafUsed(id, 3), "a failed launch does not burn the key");
    }

    function test_eachOneTimeKeyLaunchesOnce() public {
        _launch(_params("First"), 4, 0);
        CerberusLaunchpad.LaunchParams memory p = _params("Second");
        bytes32 d = this.digestOf(id, 4, creator, p);
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 4, d);
        vm.prank(creator);
        vm.expectRevert(bytes("leaf used"));
        lp.launch(p, s);
        _launch(p, 5, 0); // the next leaf is fine
        assertEq(lp.coinsCount(), 2);
    }

    function test_signatureCoversEveryField() public {
        CerberusLaunchpad.LaunchParams memory p = _signed();
        bytes32 d = this.digestOf(id, 6, creator, p);
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 6, d);

        CerberusLaunchpad.LaunchParams memory x = _signed();
        x.name = "Signed!";
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.symbol = "PQD";
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.metadataURI = "https://example.invalid/other.json";
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.profile.socials.twitter = "https://x.com/somebody-else";
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.configId = 1; // another fee tier
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.minOut = 1;
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.devTo = trader;
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.devVault = bytes32(uint256(1));
        _expectBadSig(x, s, creator, 0.2 ether);
        x = _signed();
        x.feeTo = trader;
        _expectBadSig(x, s, creator, 0.2 ether);

        x = _signed();
        x.devBuy = 0.3 ether; // another dev buy, paid for
        _expectBadSig(x, s, creator, 0.3 ether);
        vm.prank(creator);
        vm.expectRevert(bytes("value")); // the signed dev buy with another amount of money
        lp.launch{value: 0.3 ether}(p, s);
        _expectBadSig(p, s, trader, 0.2 ether); // another wallet

        CerberusLaunchpad.PQSig memory other = _sign(OTHER_ENTROPY, 6, d); // another identity's key
        other.seed = s.seed;
        other.root = s.root;
        _expectBadSig(p, other, creator, 0.2 ether);

        vm.prank(creator);
        lp.launch{value: 0.2 ether}(p, s); // untouched, it goes through
    }

    function _signed() internal view returns (CerberusLaunchpad.LaunchParams memory p) {
        p = _params("Signed");
        p.devBuy = 0.2 ether;
    }

    function _expectBadSig(CerberusLaunchpad.LaunchParams memory p, CerberusLaunchpad.PQSig memory s, address from, uint256 v)
        internal
    {
        vm.prank(from);
        vm.expectRevert(bytes("signature"));
        lp.launch{value: v}(p, s);
    }

    function test_onlyNativeQuotedTiers() public {
        assertTrue(lp.nativeQuote(TIER));
        assertFalse(lp.nativeQuote(10_000_000), "a tier that does not exist");
        CerberusLaunchpad.LaunchParams memory p = _params("No Tier");
        p.configId = 10_000_000;
        bytes32 d = this.digestOf(id, 9, creator, p);
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 9, d);
        vm.prank(creator);
        vm.expectRevert(bytes("quote"));
        lp.launch(p, s);
    }

    function test_feesAreSplitByMontra_creatorAndPlatform() public {
        vm.recordLogs();
        address token = _launch(_params("Split"), 10, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(FACTORY) && logs[i].topics[0] == SPLITTER_DEPLOYED) {
                seen = true;
                (address[] memory to, uint16[] memory shares) = abi.decode(logs[i].data, (address[], uint16[]));
                assertEq(to.length, 2);
                assertEq(to[0], creator);
                assertEq(to[1], platform);
                assertEq(shares[0], 5_000);
                assertEq(shares[1], 5_000);
            }
        }
        assertTrue(seen, "Montra deployed a fee splitter for creator + platform");
        assertGt(token.code.length, 0);
    }

    function test_noPlatformShare_creatorIsTheOnlyRecipient() public {
        lp = new CerberusLaunchpad(FACTORY, ICerberusVault(address(vault)), platform, 0);
        vm.recordLogs();
        _launch(_params("Solo"), 11, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(FACTORY) && logs[i].topics[0] == TOKEN_LAUNCHED) {
                seen = true;
                (,,,,, address feeRecipient) =
                    abi.decode(logs[i].data, (uint256, address, bool, uint256, int24, address));
                assertEq(feeRecipient, creator, "fees straight to the creator, no splitter");
            }
        }
        assertTrue(seen);
    }

    function test_launchedCoinTradesThroughTheUniversalRouter() public {
        address token = _launch(_params("Tradable"), 12, 0);
        (bytes memory commands, bytes[] memory inputs) = _buyRoute(token);
        vm.prank(trader);
        UR.execute{value: 0.5 ether}(commands, inputs, block.timestamp + 600);
        assertGt(IERC20(token).balanceOf(trader), 0, "bought in Montra's coin/HYPE pool");
    }

    /// Review finding: the dev buy is a signed number of its own. If Montra's launch fee changes between signing and
    /// sending, the launch reverts; it never turns into a different dev buy.
    function test_launchFeeChange_revertsInsteadOfResizingTheDevBuy() public {
        CerberusLaunchpad.LaunchParams memory p = _params("Fee Drift");
        p.devBuy = 1 ether;
        CerberusLaunchpad.PQSig memory s = _sign(ENTROPY, 13, this.digestOf(id, 13, creator, p));
        vm.mockCall(address(FACTORY), abi.encodeWithSelector(IMontraFactory.launchFee.selector), abi.encode(0.1 ether));
        vm.prank(creator);
        vm.expectRevert(bytes("value"));
        lp.launch{value: 1 ether}(p, s);
        vm.clearMockedCalls();
        assertFalse(lp.isLeafUsed(id, 13), "the key is not burned by the failed attempt");
        vm.prank(creator);
        lp.launch{value: 1 ether}(p, s);
    }

    /// Review finding: every signed field is in the launch's logs, so the attestation can be re-checked from logs alone.
    function test_digestCanBeRebuiltFromTheLogs() public {
        CerberusLaunchpad.LaunchParams memory p = _params("From Logs");
        p.profile.socials.twitter = "https://x.com/example";
        vm.recordLogs();
        address token = _launch(p, 14, 0.25 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 attested;
        bytes32 rebuilt;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(lp)) continue;
            if (logs[i].topics[0] == CerberusLaunchpad.Attested.selector) (attested) = abi.decode(_first(logs[i].data), (bytes32));
            if (logs[i].topics[0] == CerberusLaunchpad.Params.selector) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                CerberusLaunchpad.LaunchParams memory q = abi.decode(logs[i].data, (CerberusLaunchpad.LaunchParams));
                assertEq(q.devBuy, 0.25 ether);
                rebuilt = this.digestOf(id, 14, creator, q);
            }
        }
        assertTrue(attested != 0 && attested == rebuilt, "digest from the Params log = the attested digest");
    }

    function _first(bytes memory data) internal pure returns (bytes memory out) {
        out = new bytes(32);
        for (uint256 i; i < 32; ++i) out[i] = data[i];
    }

    /// Review finding: native coin sent here by mistake is not stuck and can not be taken by a launcher.
    function test_strayNativeCoin_goesToPlatform_notToALauncher() public {
        vm.deal(address(lp), 3 ether);
        uint256 before = creator.balance;
        _launch(_params("Stray"), 15, 0.5 ether);
        assertEq(before - creator.balance, 0.5 ether, "the launcher got none of it back");
        assertEq(address(lp).balance, 3 ether);
        vm.prank(trader);
        lp.rescueStray();
        assertEq(platform.balance, 3 ether);
        assertEq(address(lp).balance, 0);
        vm.expectRevert(bytes("nothing"));
        lp.rescueStray();
    }

    /// Review finding (found by the mainnet rehearsal): Montra's splitter rejects a recipient listed twice, so a
    /// launch whose fee wallet is the platform wallet used to revert. It now names that wallet once.
    function test_feeWalletEqualToPlatform_isOneRecipient() public {
        CerberusLaunchpad.LaunchParams memory p = _params("Same Wallet");
        p.feeTo = platform;
        vm.recordLogs();
        _launch(p, 16, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(!(logs[i].emitter == address(FACTORY) && logs[i].topics[0] == SPLITTER_DEPLOYED), "no splitter");
            if (logs[i].emitter == address(FACTORY) && logs[i].topics[0] == TOKEN_LAUNCHED) {
                seen = true;
                (,,,,, address feeRecipient) = abi.decode(logs[i].data, (uint256, address, bool, uint256, int24, address));
                assertEq(feeRecipient, platform);
            }
        }
        assertTrue(seen);
    }

    function test_constructorAndPlatform() public {
        vm.expectRevert(bytes("share"));
        new CerberusLaunchpad(FACTORY, ICerberusVault(address(vault)), platform, 10_000);
        vm.expectRevert(bytes("platform"));
        new CerberusLaunchpad(FACTORY, ICerberusVault(address(vault)), address(0), 0);
        vm.expectRevert(bytes("code"));
        new CerberusLaunchpad(IMontraFactory(makeAddr("no code")), ICerberusVault(address(vault)), platform, 0);

        vm.expectRevert(bytes("platform"));
        lp.setPlatform(trader);
        vm.prank(platform);
        lp.setPlatform(trader);
        assertEq(lp.platform(), trader);
    }
}
