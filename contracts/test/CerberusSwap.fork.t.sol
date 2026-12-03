// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {CerberusSwap, CerberusBox, ICerberusVault, IUniversalRouter, Tokens} from "../src/CerberusSwap.sol";
import {CerberusVault} from "../src/CerberusVault.sol";
import {Wots, FeeToken} from "./CerberusVault.t.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

interface ILiveVault is ICerberusVault {
    function digest(bytes32 id, Transfer[] calldata transfers, address relayer, uint256 fee, bytes32 nextKey)
        external
        view
        returns (bytes32);
    function accounts(bytes32 id) external view returns (bytes32 key, uint64 nonce);
    function balanceOf(bytes32 id, address token) external view returns (uint256);
}

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external;
}

interface IERC20T {
    function transfer(address, uint256) external returns (bool);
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

struct Route {
    bytes commands;
    bytes[] inputs;
}

/// ERC-20 whose transfers to chosen addresses can be switched off, and that can try to re-enter CerberusSwap.
contract SwitchToken is MockERC20("Switch", "SWT", 18) {
    mapping(address => bool) public blockedTo;
    CerberusSwap public target;
    CerberusSwap.Order public order;
    bool public reentered;

    function blockTo(address a, bool b) external {
        blockedTo[a] = b;
    }

    function arm(CerberusSwap t, CerberusSwap.Order calldata o) external {
        target = t;
        order = o;
    }

    function _hook(address to) internal {
        require(!blockedTo[to], "blocked");
        if (address(target) != address(0)) {
            try target.rescue(order, address(this)) {
                reentered = true;
            } catch {}
        }
    }

    function transfer(address to, uint256 v) external override returns (bool) {
        _hook(to);
        return _t(msg.sender, to, v);
    }

    function transferFrom(address f, address to, uint256 v) external override returns (bool) {
        _hook(to);
        if (allowance[f][msg.sender] != type(uint256).max) allowance[f][msg.sender] -= v;
        return _t(f, to, v);
    }
}

contract Toggle {
    bool public open;

    function set(bool o) external {
        open = o;
    }

    receive() external payable {
        require(open, "closed");
    }
}

/// Runs against an Elysium fork (chain 99901): a CerberusVault deployed by the test, the chain's real Universal Router
/// and real Montra-launched coins in their real Uniswap v4 coin/HYPE pools (Montra's hook, dynamic-fee flag):
///   forge test --match-contract CerberusSwapFork --fork-url https://rpc.montramarkets.xyz
/// "ETH" below is the chain's native coin (HYPE on Elysium). There is no v2/v3 on this chain's launch path, so the
/// mainnet v2/v3 round trips are gone; every route is one Montra v4 pool.
contract CerberusSwapForkTest is Test {
    ILiveVault VAULT;
    IUniversalRouter constant UR = IUniversalRouter(0xA13f7611115752DEB2B13813BDDE16A5073e4b45);
    address constant MONTRA_HOOK = 0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC;
    uint24 constant DYNAMIC_FEE = 0x800000;
    int24 constant SPACING = 200;
    /// Stand-ins for the product coin: real Montra launches, native-HYPE quote. COIN = EACCAT (1% tier),
    /// OTHER = LiquidV (2% tier). The product coin itself is not launched yet.
    address constant COIN = 0x32193Afd14c53f12c45A4c04ECA9F7Ba98e3ec71;
    address constant OTHER = 0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D;
    /// A coin still on its launch curve at the pinned block (ICEBERG, launched minutes earlier, "graduating").
    address constant YOUNG = 0xdf8efa24c502e539290d4B621963382f377930d4;
    address constant ETH = address(0);
    uint256 constant FEE_BPS = 50;
    uint256 constant CONTRACT_BALANCE = 1 << 255;
    address constant MSG_SENDER = address(1);
    address constant ADDRESS_THIS = address(2);

    CerberusSwap swap;
    address platform = makeAddr("cerberus-swap-platform-7c1");
    address relayer = makeAddr("cerberus-swap-relayer-7c1");
    address funder = makeAddr("cerberus-swap-funder-7c1");
    uint256 seed = uint256(keccak256("cerberus-swap-fork-seed-7c1"));
    bytes32 id;
    /// ETH that already sits at the address the test deploys to (people send dust to well-known test addresses on
    /// a live chain). It must stay put: stray ETH is never handed to a swapper.
    uint256 stray;

    function setUp() public {
        if (block.chainid != 99901) vm.skip(true);
        VAULT = ILiveVault(address(new CerberusVault()));
        swap = new CerberusSwap(VAULT, UR, platform, FEE_BPS);
        stray = address(swap).balance;
        id = Wots.pk(seed, 0);
        vm.deal(funder, 100 ether);
        vm.prank(funder);
        VAULT.depositETH{value: 10 ether}(id);
    }

    // ------------------------------------------------------------------ helpers

    function _nonce() internal view returns (uint64 n) {
        (, n) = VAULT.accounts(id);
    }

    function _order(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, uint256 tip, Route memory r)
        internal
        view
        returns (CerberusSwap.Order memory)
    {
        return CerberusSwap.Order(
            id,
            _nonce(),
            tokenIn,
            tokenOut,
            amountIn,
            minOut,
            tip,
            address(0),
            uint64(block.timestamp + 600),
            keccak256(abi.encode(r.commands, r.inputs))
        );
    }

    function _sign(CerberusSwap.Order memory o) internal view returns (bytes32 nextKey, bytes32[67] memory sig) {
        nextKey = Wots.pk(seed, o.nonce + 1);
        ICerberusVault.Transfer[] memory t = new ICerberusVault.Transfer[](1);
        t[0] = ICerberusVault.Transfer(o.tokenIn, swap.boxOf(o), o.amountIn);
        sig = Wots.sign(seed, o.nonce, VAULT.digest(o.id, t, address(swap), 0, nextKey));
    }

    function _run(CerberusSwap.Order memory o, Route memory r, address who) internal {
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.prank(who);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
    }

    /// Uniswap v4, one pool: settle whatever the router holds, swap all of it, take everything out to the caller.
    function _v4(address tokenIn, address tokenOut) internal pure returns (Route memory r) {
        (address c0, address c1) = tokenIn < tokenOut ? (tokenIn, tokenOut) : (tokenOut, tokenIn);
        bytes[] memory p = new bytes[](3);
        p[0] = abi.encode(tokenIn, CONTRACT_BALANCE, false);
        p[1] = abi.encode(ExactInputSingleParams(PoolKey(c0, c1, DYNAMIC_FEE, SPACING, MONTRA_HOOK), tokenIn == c0, 0, 0, ""));
        p[2] = abi.encode(tokenOut, uint256(0));
        r.commands = hex"10";
        r.inputs = new bytes[](1);
        r.inputs[0] = abi.encode(abi.encodePacked(uint8(0x0b), uint8(0x06), uint8(0x0f)), p); // SETTLE, SWAP_IN_SINGLE, TAKE_ALL
    }

    function _bunkerRoute(bool buy) internal pure returns (Route memory) {
        return buy ? _v4(ETH, COIN) : _v4(COIN, ETH);
    }

    function _assertClean(CerberusSwap.Order memory o) internal view {
        address box = swap.boxOf(o);
        assertEq(address(swap).balance, swap.owed() + stray, "swap holds only owed fees");
        assertEq(box.balance, 0, "box empty (ETH)");
        if (o.tokenIn != ETH) {
            assertEq(IERC20(o.tokenIn).balanceOf(box), 0, "box empty (token in)");
            assertEq(IERC20(o.tokenIn).balanceOf(address(swap)), 0, "swap holds no token in");
        }
        if (o.tokenOut != ETH) assertEq(IERC20(o.tokenOut).balanceOf(address(swap)), 0, "swap holds no token out");
    }

    function _buyCoin(uint256 ethIn) internal returns (uint256 out) {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, ethIn, 1, 0, r);
        uint256 b0 = VAULT.balanceOf(id, COIN);
        _run(o, r, funder);
        out = VAULT.balanceOf(id, COIN) - b0;
    }

    // ------------------------------------------------------------------ swaps

    function test_buy_montra_coin() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        uint256 urCoin = IERC20(COIN).balanceOf(address(UR));
        uint256 funderEth = funder.balance;

        vm.prank(funder);
        uint256 g = gasleft();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        console2.log("gas: buy v4", g - gasleft());

        uint256 out = VAULT.balanceOf(id, COIN);
        assertGt(out, 0, "account credited with the coin");
        assertEq(VAULT.balanceOf(id, ETH), 9 ether, "exactly 1 ETH left the account");
        assertEq(platform.balance, 0.005 ether, "0.5% of the ETH side to the platform");
        assertEq(funder.balance, funderEth, "submitter paid nothing but gas, got no tip");
        assertEq(_nonce(), 1, "key rotated");
        assertEq(IERC20(COIN).balanceOf(address(UR)), urCoin, "nothing left in the router");
        _assertClean(o);
        console2.log("1 HYPE ->", out / 1e18, "coin");
    }

    /// Dry run: the net ETH a sell of `amount` COIN credits right now.
    function _probeSell(uint256 amount, uint256 tip) internal returns (uint256 net) {
        Route memory r = _bunkerRoute(false);
        uint256 snap = vm.snapshotState();
        uint256 e0 = VAULT.balanceOf(id, ETH);
        _run(_order(COIN, ETH, amount, 1, tip, r), r, relayer);
        net = VAULT.balanceOf(id, ETH) - e0;
        vm.revertToState(snap);
    }

    function test_sell_montra_coin_relayed_with_tip() public {
        uint256 bought = _buyCoin(1 ether);
        uint256 tip = 0.001 ether;
        uint256 net = _probeSell(bought / 2, tip);
        Route memory r = _bunkerRoute(false);
        CerberusSwap.Order memory o = _order(COIN, ETH, bought / 2, net, tip, r); // demand exactly what the pool gives
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        uint256 p0 = platform.balance;
        vm.prank(relayer);
        uint256 g = gasleft();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        console2.log("gas: sell v4", g - gasleft());

        uint256 fee = platform.balance - p0;
        assertEq(VAULT.balanceOf(id, ETH), 9 ether + net, "account credited with the net ETH");
        assertEq(relayer.balance, tip, "relayer got the tip");
        assertEq(fee, ((net + fee + tip) * FEE_BPS) / 10_000, "fee is 0.5% of the gross ETH out");
        assertEq(VAULT.balanceOf(id, COIN), bought - bought / 2, "only the sold half left");
        assertEq(_nonce(), 2);
        _assertClean(o);
    }

    function test_sell_oneWeiTooGreedy_changesNothing() public {
        uint256 bought = _buyCoin(1 ether);
        uint256 net = _probeSell(bought / 2, 0);
        Route memory r = _bunkerRoute(false);
        CerberusSwap.Order memory o = _order(COIN, ETH, bought / 2, net + 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.prank(relayer);
        vm.expectPartialRevert(CerberusSwap.TooLittle.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 1, "a failed swap does not burn the key");
        assertEq(VAULT.balanceOf(id, COIN), bought);
    }

    function _roundTrip(address token, uint256 floor, string memory label) internal {
        uint256 n = _nonce();
        uint256 got = _leg(ETH, token, 0.5 ether, 0, funder, string.concat("gas: buy ", label));
        assertGt(got, 0, "token credited");
        uint256 back = _leg(token, ETH, got, 0.0005 ether, relayer, string.concat("gas: sell ", label));
        assertEq(VAULT.balanceOf(id, token), 0, "all sold");
        assertGt(back, floor, "round trip keeps most of the HYPE");
        assertLt(back, 0.5 ether);
        assertEq(_nonce(), n + 2);
    }

    /// One swap through the Montra pool of the non-native side; returns what the account was credited.
    function _leg(address tokenIn, address tokenOut, uint256 amountIn, uint256 tip, address who, string memory label)
        internal
        returns (uint256 credited)
    {
        Route memory r = _v4(tokenIn, tokenOut);
        CerberusSwap.Order memory o = _order(tokenIn, tokenOut, amountIn, 1, tip, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        uint256 b0 = VAULT.balanceOf(id, tokenOut);
        vm.prank(who);
        uint256 g = gasleft();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        console2.log(label, g - gasleft());
        credited = VAULT.balanceOf(id, tokenOut) - b0;
        _assertClean(o);
    }

    /// 0.5 in: 0.5% (CerberusSwap) + 1% (pool) each way, a 0.0005 tip and the price impact.
    function test_roundTrip_montra_1pctTier() public {
        _roundTrip(COIN, 0.47 ether, "montra v4 1%");
    }

    /// The 2% Montra tier costs 2% each way.
    function test_roundTrip_montra_2pctTier() public {
        _roundTrip(OTHER, 0.46 ether, "montra v4 2%");
    }

    /// A coin that has not graduated yet trades through the same pool key. Thin pool, so the floor is lower.
    function test_roundTrip_montra_beforeGraduation() public {
        _roundTrip(YOUNG, 0.44 ether, "montra v4 young");
    }

    /// The vault gives every token send a fixed 250,000 gas. A Montra coin's transfer (it does more than a plain
    /// ERC-20) has to fit, or sends would land in `claimable` and sells could not start.
    function test_montraTransferFitsTheVaultSendBudget() public {
        address[3] memory coins = [COIN, OTHER, YOUNG];
        for (uint256 i; i < 3; ++i) {
            uint256 got = _leg(ETH, coins[i], 0.3 ether, 0, funder, "gas: buy");
            address fresh = address(uint160(uint256(keccak256(abi.encode("fresh-holder", i)))));
            vm.prank(address(VAULT));
            uint256 g = gasleft();
            IERC20T(coins[i]).transfer(fresh, got / 2); // to an address that never held the coin
            g -= gasleft();
            console2.log("gas: coin transfer to a new holder", g);
            assertLt(g, 200_000, "comfortably inside the 250,000 budget");
        }
    }

    function test_unspentEthGoesBackToTheCerberus() public {
        // a route that only swaps 0.4 of the ETH it is given and sweeps the rest back to the caller
        bytes[] memory p = new bytes[](3);
        p[0] = abi.encode(ExactInputSingleParams(PoolKey(ETH, COIN, DYNAMIC_FEE, SPACING, MONTRA_HOOK), true, 0.4 ether, 0, ""));
        p[1] = abi.encode(ETH, uint256(0.4 ether));
        p[2] = abi.encode(COIN, uint256(0));
        Route memory r;
        r.commands = hex"1004"; // V4_SWAP, SWEEP
        r.inputs = new bytes[](2);
        r.inputs[0] = abi.encode(abi.encodePacked(uint8(0x06), uint8(0x0c), uint8(0x0f)), p);
        r.inputs[1] = abi.encode(ETH, MSG_SENDER, uint256(0));

        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        _run(o, r, funder);
        // 1 ETH out, 0.005 fee, 0.4 swapped, 0.595 handed back
        assertEq(VAULT.balanceOf(id, ETH), 9 ether + 0.595 ether);
        assertEq(platform.balance, 0.005 ether);
        _assertClean(o);
    }

    function test_anyoneMaySubmit_andGetsTheTip() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0.002 ether, r);
        address stranger = makeAddr("cerberus-swap-stranger-7c1");
        _run(o, r, stranger);
        assertEq(stranger.balance, 0.002 ether);
        assertGt(VAULT.balanceOf(id, COIN), 0, "output still went to the account that signed");
        assertEq(IERC20(COIN).balanceOf(stranger), 0);
    }

    // ------------------------------------------------------------------ tampering

    function test_changedRoute_reverts() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        Route memory evil = _v4(ETH, OTHER);
        vm.expectRevert(CerberusSwap.BadRoute.selector);
        swap.run(o, nextKey, sig, evil.commands, evil.inputs);
    }

    function test_changedOrder_breaksTheSignature() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);

        CerberusSwap.Order memory x = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        x.minOut = 0; // let it fill at any price
        vm.expectRevert(CerberusVault.BadSignature.selector);
        swap.run(x, nextKey, sig, r.commands, r.inputs);

        x = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        x.id = Wots.pk(seed + 1, 0); // send the output to another account
        vm.expectRevert(CerberusVault.UnknownAccount.selector);
        swap.run(x, nextKey, sig, r.commands, r.inputs);

        x = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        x.tip = 0.9 ether;
        vm.expectRevert(CerberusVault.BadSignature.selector);
        swap.run(x, nextKey, sig, r.commands, r.inputs);

        x = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        x.amountIn = 10 ether;
        vm.expectRevert(CerberusVault.BadSignature.selector);
        swap.run(x, nextKey, sig, r.commands, r.inputs);

        x = _order(ETH, COIN, 1 ether, 1e24, 0, r);
        x.deadline = uint64(block.timestamp + 365 days);
        vm.expectRevert(CerberusVault.BadSignature.selector);
        swap.run(x, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 0);
    }

    function test_swapSignatureIsUselessOutsideCerberusSwap() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        ICerberusVault.Transfer[] memory t = new ICerberusVault.Transfer[](1);
        t[0] = ICerberusVault.Transfer(ETH, swap.boxOf(o), 1 ether);
        vm.expectRevert(CerberusVault.NotRelayer.selector);
        VAULT.execute(id, t, address(swap), 0, nextKey, sig);
        // ...and not redirectable to a wallet
        t[0].to = address(this);
        vm.expectRevert(CerberusVault.BadSignature.selector);
        VAULT.execute(id, t, address(0), 0, nextKey, sig);
    }

    function test_badOrders() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, ETH, 1 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.expectRevert(CerberusSwap.BadOrder.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);

        o = _order(OTHER, COIN, 1e18, 1, 0, r);
        (nextKey, sig) = _sign(o);
        vm.expectRevert(CerberusSwap.BadOrder.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);

        // tip + fee eat the whole input
        o = _order(ETH, COIN, 0.001 ether, 1, 0.001 ether, r);
        (nextKey, sig) = _sign(o);
        vm.expectRevert(CerberusSwap.BadOrder.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
    }

    function test_constructorChecks() public {
        vm.expectRevert(CerberusSwap.BadConfig.selector);
        new CerberusSwap(VAULT, UR, platform, 101);
        vm.expectRevert(CerberusSwap.BadConfig.selector);
        new CerberusSwap(VAULT, UR, address(0), 50);
        vm.expectRevert(CerberusSwap.BadConfig.selector);
        new CerberusSwap(ICerberusVault(makeAddr("no-code")), UR, platform, 50);
    }

    // ------------------------------------------------------------------ who may submit

    function test_submitterLock_onlyTheNamedAddressSwaps_anyoneHandsBack() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0.001 ether, r);
        o.submitter = relayer;
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        address sniper = makeAddr("cerberus-swap-sniper-7c1");

        // a bot that copies the pending transaction gets nothing
        vm.prank(sniper);
        vm.expectRevert(CerberusSwap.NotSubmitter.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 0);

        uint256 snap = vm.snapshotState();
        vm.prank(relayer);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertGt(VAULT.balanceOf(id, COIN), 0);
        assertEq(relayer.balance, 0.001 ether);
        vm.revertToState(snap);

        // if the named submitter never shows up, anyone can hand the order back once it has expired
        vm.warp(o.deadline + 1);
        vm.prank(sniper);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 1, "the account is not stuck");
        assertEq(VAULT.balanceOf(id, ETH), 10 ether - 0.001 ether);
        assertEq(VAULT.balanceOf(id, COIN), 0);
    }

    function test_submitterIsPartOfTheSignedOrder() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0.001 ether, r);
        o.submitter = relayer;
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        o.submitter = address(this); // rewrite it to myself
        vm.expectRevert(CerberusVault.BadSignature.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
    }

    /// A deadline further away than MAX_LIFE can not freeze the account: the order is returnable straight away.
    function test_farDeadline_isOnlyReturnable() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, type(uint256).max, 0, r);
        o.deadline = type(uint64).max;
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 1, "key rotated at once");
        assertEq(VAULT.balanceOf(id, ETH), 10 ether, "handed back, not swapped");
        assertEq(VAULT.balanceOf(id, COIN), 0);

        // exactly MAX_LIFE away is still a live swap
        o = _order(ETH, COIN, 1 ether, 1, 0, r);
        o.deadline = uint64(block.timestamp + swap.MAX_LIFE());
        (nextKey, sig) = _sign(o);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertGt(VAULT.balanceOf(id, COIN), 0);
    }

    // ------------------------------------------------------------------ after the deadline

    function test_expired_ethOrder_handsEverythingBack() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, type(uint256).max, 0.001 ether, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);

        // can not fill: nothing changes, the key is not burned
        vm.prank(relayer);
        vm.expectPartialRevert(CerberusSwap.TooLittle.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 0);
        assertEq(VAULT.balanceOf(id, ETH), 10 ether);

        // same signature after the deadline: funds come back, key rotates, no swap fee
        vm.warp(o.deadline + 1);
        vm.prank(relayer);
        uint256 g = gasleft();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        console2.log("gas: hand back ETH", g - gasleft());
        assertEq(_nonce(), 1, "key rotated");
        assertEq(VAULT.balanceOf(id, ETH), 10 ether - 0.001 ether, "all back but the tip");
        assertEq(relayer.balance, 0.001 ether);
        assertEq(platform.balance, 0, "no fee on a returned order");
        assertEq(VAULT.balanceOf(id, COIN), 0);
        _assertClean(o);

        // and the account works as usual with the next key
        assertGt(_buyCoin(1 ether), 0);
    }

    function test_expired_tokenOrder_handsTokensBack_noTip() public {
        uint256 bought = _buyCoin(1 ether);
        Route memory r = _bunkerRoute(false);
        CerberusSwap.Order memory o = _order(COIN, ETH, bought, type(uint128).max, 0.001 ether, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.warp(o.deadline + 1);
        vm.prank(relayer);
        uint256 g = gasleft();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        console2.log("gas: hand back token", g - gasleft());
        assertEq(VAULT.balanceOf(id, COIN), bought, "tokens back in the account");
        assertEq(VAULT.balanceOf(id, ETH), 9 ether);
        assertEq(relayer.balance, 0, "a tip is only ever paid out of ETH");
        assertEq(_nonce(), 2);
        _assertClean(o);
    }

    function test_expired_garbageRouteStillReturns() public {
        Route memory r; // a route nobody could execute; irrelevant after the deadline
        r.commands = hex"ff";
        r.inputs = new bytes[](0);
        CerberusSwap.Order memory o = _order(ETH, COIN, 2 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.expectRevert();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        vm.warp(o.deadline + 1);
        swap.run(o, nextKey, sig, hex"", new bytes[](0)); // route not even needed
        assertEq(VAULT.balanceOf(id, ETH), 10 ether);
        assertEq(_nonce(), 1);
    }

    /// For every gas limit the submitter can pick, a post-deadline run either reverts or returns the funds in full.
    function test_expired_lowGasCanNotStrand() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.warp(o.deadline + 1);
        uint256 ok;
        for (uint256 g = 100_000; g <= 1_200_000; g += 25_000) {
            uint256 snap = vm.snapshotState();
            try swap.run{gas: g}(o, nextKey, sig, r.commands, r.inputs) {
                ++ok;
                assertEq(VAULT.balanceOf(id, ETH), 10 ether, "returned in full");
                assertEq(swap.boxOf(o).balance, 0, "nothing stranded");
            } catch {
                assertEq(_nonce(), 0);
            }
            vm.revertToState(snap);
        }
        assertGt(ok, 0);
    }

    // ------------------------------------------------------------------ stranded funds

    function _switchToken() internal returns (SwitchToken t) {
        t = new SwitchToken();
        t.mint(funder, 1000 ether);
        vm.startPrank(funder);
        t.approve(address(VAULT), type(uint256).max);
        VAULT.deposit(id, address(t), 1000 ether);
        vm.stopPrank();
    }

    function test_stranded_boxCanNotPay_thenRescue() public {
        SwitchToken t = _switchToken();
        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 400 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        address box = swap.boxOf(o);
        t.blockTo(address(swap), true);
        vm.warp(o.deadline + 1);

        vm.expectEmit(true, true, false, true, address(swap));
        emit CerberusSwap.Stranded(id, address(t), box);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 1, "the key still rotated: the account is not stuck");
        assertEq(t.balanceOf(box), 400 ether, "funds wait in the box");
        assertEq(VAULT.balanceOf(id, address(t)), 600 ether);

        vm.expectRevert();
        swap.rescue(o, address(t));

        t.blockTo(address(swap), false);
        vm.prank(makeAddr("anyone"));
        assertEq(swap.rescue(o, address(t)), 400 ether);
        assertEq(VAULT.balanceOf(id, address(t)), 1000 ether, "back in the same account");
        assertEq(t.balanceOf(box), 0);

        vm.expectRevert(CerberusSwap.NothingThere.selector);
        swap.rescue(o, address(t));
    }

    function test_stranded_vaultCouldNotSend_thenRescueClaims() public {
        SwitchToken t = _switchToken();
        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 400 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        address box = swap.boxOf(o);
        t.blockTo(box, true);

        // before the deadline nothing can be swapped, so nothing happens
        vm.expectRevert();
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 0);

        vm.warp(o.deadline + 1);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 1);
        assertEq(VAULT.claimable(box, address(t)), 400 ether, "the vault owes the box");

        t.blockTo(box, false);
        assertEq(swap.rescue(o, address(t)), 400 ether);
        assertEq(VAULT.balanceOf(id, address(t)), 1000 ether);
        assertEq(VAULT.claimable(box, address(t)), 0);
    }

    /// A token that takes 10% on every transfer: nothing may get stuck on the way back (three hops = 72.9% left).
    function test_taxedToken_expiredOrderStillReturns() public {
        FeeToken t = new FeeToken();
        t.mint(funder, 1000 ether);
        vm.startPrank(funder);
        t.approve(address(VAULT), type(uint256).max);
        VAULT.deposit(id, address(t), 1000 ether);
        vm.stopPrank();
        assertEq(VAULT.balanceOf(id, address(t)), 900 ether);

        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 900 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        vm.warp(o.deadline + 1);
        vm.expectEmit(true, true, false, true, address(swap));
        emit CerberusSwap.Returned(id, address(t), 729 ether, address(this));
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(VAULT.balanceOf(id, address(t)), 656.1 ether, "everything that survived the token tax is back");
        assertEq(t.balanceOf(swap.boxOf(o)), 0);
        assertEq(t.balanceOf(address(swap)), 0);
    }

    function test_taxedToken_rescueWorks() public {
        FeeToken t = new FeeToken();
        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 1, 1, 0, r);
        t.mint(swap.boxOf(o), 100 ether);
        swap.rescue(o, address(t));
        assertEq(VAULT.balanceOf(id, address(t)), 81 ether);
    }

    /// The vault could not deliver the tokens (it books them as claimable). Dust in the box must not turn that into
    /// a "swap" of the dust that burns the key and leaves the real amount behind.
    function test_vaultCouldNotDeliver_dustCanNotFakeASwap() public {
        SwitchToken t = _switchToken();
        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 400 ether, 0, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        address box = swap.boxOf(o);
        t.mint(box, 1); // attacker's dust, sent before the transfer is blocked
        t.mint(address(swap), 1);
        t.blockTo(box, true);
        vm.expectRevert(CerberusSwap.NothingThere.selector);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertEq(_nonce(), 0, "key not burned");
        assertEq(VAULT.balanceOf(id, address(t)), 1000 ether);
        assertEq(VAULT.claimable(box, address(t)), 0);
    }

    /// Tokens that end up in CerberusSwap by mistake belong to nobody's order: no order and no rescue can take them.
    function test_strayTokens_areNotHandedOut() public {
        SwitchToken t = new SwitchToken();
        t.mint(address(swap), 1000 ether);
        Route memory r;
        CerberusSwap.Order memory mine = _order(address(t), ETH, 1, 1, 0, r);
        vm.expectRevert(CerberusSwap.NothingThere.selector);
        swap.rescue(mine, address(t));
        assertEq(t.balanceOf(address(swap)), 1000 ether);

        // nor does a buy of that token pick them up
        Route memory buy = _v4(ETH, OTHER);
        vm.prank(funder);
        UR.execute{value: 0.2 ether}(buy.commands, buy.inputs, block.timestamp + 600); // funder buys OTHER...
        uint256 strays = IERC20(OTHER).balanceOf(funder);
        assertGt(strays, 0);
        vm.prank(funder);
        IERC20T(OTHER).transfer(address(swap), strays); // ...and sends it to CerberusSwap by mistake
        uint256 snap = vm.snapshotState();
        vm.prank(address(swap));
        IERC20T(OTHER).transfer(funder, strays); // what the same buy credits when nothing stray is there
        _run(_order(ETH, OTHER, 0.5 ether, 1, 0, buy), buy, funder);
        uint256 honest = VAULT.balanceOf(id, OTHER);
        vm.revertToState(snap);
        _run(_order(ETH, OTHER, 0.5 ether, 1, 0, buy), buy, funder);
        assertEq(VAULT.balanceOf(id, OTHER), honest, "credited the swap output only");
        assertEq(IERC20(OTHER).balanceOf(address(swap)), strays, "strays stay put");

        // nor a sell
        Route memory sell = _v4(OTHER, ETH);
        _run(_order(OTHER, ETH, honest, 1, 0, sell), sell, funder);
        assertEq(VAULT.balanceOf(id, OTHER), 0);
        assertEq(IERC20(OTHER).balanceOf(address(swap)), strays);
    }

    function test_rescue_returnsStrayFundsOfAnyToken() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        address box = swap.boxOf(o);
        vm.deal(box, 0.3 ether); // somebody sends ETH to a box that was never used
        swap.rescue(o, ETH);
        assertEq(VAULT.balanceOf(id, ETH), 10.3 ether);
        assertEq(box.balance, 0);
        _run(o, r, funder); // the order itself still works afterwards (box already deployed)
        assertGt(VAULT.balanceOf(id, COIN), 0);
    }

    function test_tokenCanNotReenter() public {
        SwitchToken t = _switchToken();
        Route memory r;
        CerberusSwap.Order memory o = _order(address(t), ETH, 400 ether, 1, 0, r);
        (bytes32 nextKey, bytes32[67] memory sig) = _sign(o);
        t.arm(swap, o);
        vm.warp(o.deadline + 1);
        swap.run(o, nextKey, sig, r.commands, r.inputs);
        assertFalse(t.reentered(), "rescue is locked while run is in progress");
        assertEq(VAULT.balanceOf(id, address(t)), 1000 ether);
    }

    // ------------------------------------------------------------------ box

    function test_box_onlySwapCanSweep() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        address box = swap.boxOf(o);
        assertEq(box.code.length, 0, "no code before first use");
        _run(o, r, funder);
        assertEq(box.code.length, 45, "EIP-1167 proxy");
        vm.deal(box, 1 ether);
        vm.expectRevert(CerberusBox.NotSwap.selector);
        CerberusBox(payable(box)).sweep(ETH);
        address impl = swap.BOX();
        vm.expectRevert(CerberusBox.NotSwap.selector);
        CerberusBox(payable(impl)).sweep(ETH);
        assertEq(box.balance, 1 ether);
    }

    function test_boxAddress_dependsOnEveryField() public view {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        address a = swap.boxOf(o);
        CerberusSwap.Order memory x = _order(ETH, COIN, 1 ether, 1, 0, r); // a copy, not an alias
        x.nonce += 1;
        assertTrue(swap.boxOf(x) != a);
        x.nonce = o.nonce;
        x.minOut += 1;
        assertTrue(swap.boxOf(x) != a);
        x.minOut = o.minOut;
        x.route = bytes32(uint256(o.route) ^ 1);
        assertTrue(swap.boxOf(x) != a);
        x.route = o.route;
        x.submitter = address(1);
        assertTrue(swap.boxOf(x) != a);
        x.submitter = o.submitter;
        assertEq(swap.boxOf(x), a);
    }

    // ------------------------------------------------------------------ fee plumbing

    function test_fee_owedWhenPlatformCanNotReceive_thenCollect() public {
        Toggle p = new Toggle();
        uint256 p0 = address(p).balance; // the fork may already hold dust at this address
        vm.prank(platform);
        swap.setPlatform(address(p));
        _buyCoin(1 ether);
        assertEq(swap.owed(), 0.005 ether, "kept for later");
        assertEq(address(swap).balance, 0.005 ether + stray);

        vm.expectRevert(CerberusSwap.PayFailed.selector);
        swap.collect();
        p.set(true);
        swap.collect();
        assertEq(address(p).balance - p0, 0.005 ether);
        assertEq(swap.owed(), 0);
        vm.expectRevert(CerberusSwap.NothingThere.selector);
        swap.collect();

        // owed fees are never handed to the next swapper
        p.set(false);
        _buyCoin(1 ether);
        uint256 bunkerBefore = VAULT.balanceOf(id, ETH);
        _buyCoin(1 ether);
        assertEq(VAULT.balanceOf(id, ETH), bunkerBefore - 1 ether);
        assertEq(swap.owed(), 0.01 ether);
    }

    function test_setPlatform_onlyPlatform() public {
        vm.expectRevert(CerberusSwap.NotPlatform.selector);
        swap.setPlatform(address(this));
        vm.prank(platform);
        vm.expectRevert(CerberusSwap.BadConfig.selector);
        swap.setPlatform(address(0));
        vm.prank(platform);
        swap.setPlatform(relayer);
        assertEq(swap.platform(), relayer);
    }

    function test_handBack_onlySelf() public {
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, 1 ether, 1, 0, r);
        vm.expectRevert(CerberusSwap.NotSelf.selector);
        swap.handBack(o, address(this));
    }

    function testFuzz_buyThenSell_neverLeavesDust(uint256 ethIn, uint256 tip) public {
        ethIn = bound(ethIn, 0.001 ether, 5 ether);
        tip = bound(tip, 0, ethIn / 4);
        Route memory r = _bunkerRoute(true);
        CerberusSwap.Order memory o = _order(ETH, COIN, ethIn, 1, tip, r);
        _run(o, r, relayer);
        uint256 fee = (ethIn * FEE_BPS) / 10_000;
        assertEq(platform.balance, fee);
        assertEq(relayer.balance, tip);
        assertEq(VAULT.balanceOf(id, ETH), 10 ether - ethIn);
        _assertClean(o);

        uint256 held = VAULT.balanceOf(id, COIN);
        r = _bunkerRoute(false);
        o = _order(COIN, ETH, held, 1, 0, r);
        _run(o, r, relayer);
        assertEq(VAULT.balanceOf(id, COIN), 0);
        _assertClean(o);
    }
}
