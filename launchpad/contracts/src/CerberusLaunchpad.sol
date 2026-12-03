// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {XMSS} from "./XMSS.sol";

// ---------------------------------------------------------------- Montra launch factory (only what we call)

struct MontraSocials {
    string telegram;
    string twitter;
    string discord;
    string website;
    string extra;
}

struct MontraProfile {
    string logo;
    string description;
    MontraSocials socials;
}

struct MontraPermit {
    uint256 deadline;
    uint8 v;
    bytes32 r;
    bytes32 s;
}

struct MontraLaunch {
    string name;
    string symbol;
    string metadataURI;
    MontraProfile profile;
    uint256 configId;
    uint256 supply;
    bytes32 salt;
    address[] feeRecipients;
    uint16[] feeShares;
    uint256 firstBuyAmount;
    uint256 firstBuyMinOut;
    MontraPermit permit;
}

interface IMontraFactory {
    function launch(MontraLaunch calldata p) external payable returns (address token, bytes32 poolId);
    function predictTokenAddress(address sender, bytes32 salt, uint256 configId) external view returns (address);
    function launchFee() external view returns (uint256);
}

interface ICerberusVault {
    function deposit(bytes32 id, address token, uint256 amount) external;
}

/// @title CerberusLaunchpad (Montra edition)
/// @notice Launches coins on the Montra launchpad (Elysium) whose provenance is a hash-based (post-quantum)
///         signature, verified on-chain.
///
///         WHAT THIS CONTRACT DOES. A creator's identity is a Merkle root over 1,024 Winternitz one-time keys (see
///         XMSS.sol), generated from the creator's 24-word phrase without touching an elliptic curve. `launch` checks
///         the creator's XMSS signature over every field of the coin (name, ticker, metadata, the Montra fee tier,
///         the dev buy and its minimum, where the dev bag and the creator fees go, and the launching wallet) BEFORE
///         anything is created, burns that one-time key in an on-chain bitmap, and only then calls Montra's factory.
///         The check happened in the launch transaction, and the signature and every signed field are in its logs, so anyone can re-verify
///         it with keccak256 alone. The dev buy can land directly in a CerberusVault account.
///
///         WHAT IT DOES NOT DO. The coin, its pool, its liquidity and its trading fees are Montra's, not this
///         contract's. The token is Montra's token contract, the pool is the Uniswap v4 coin/HYPE pool behind
///         Montra's hook, and the seed liquidity sits in that hook. Montra's factory is an upgradeable proxy with an
///         owner. None of that is governed by a post-quantum key or by this contract:
///           - Montra records THIS contract as the coin's creator (it is the caller of the factory).
///           - Creator fees are paid by Montra's fee splitter to `feeTo`, an ordinary address. That address can
///             redirect its share with a normal (ECDSA) transaction; there is no post-quantum-only fee control.
///           - Fees cannot be paid straight into a CerberusVault account (the splitter pays addresses).
///         This contract only proves who authorised the launch and what they authorised.
///
///         Supply is fixed at 1,000,000,000. Only Montra tiers quoted in the native coin (HYPE) are accepted.
///
///         No owner, no admin, no upgrade, no pause. `platform` can only change where new launches send the
///         platform share of creator fees.
contract CerberusLaunchpad {
    uint256 public constant SUPPLY = 1_000_000_000e18;
    /// @dev Montra fee shares are basis points of the creator side and must add up to this.
    uint16 internal constant SHARES_TOTAL = 10_000;
    address internal constant ARB_SYS = address(100);

    bytes32 public constant LAUNCH_TAG = keccak256("CerberusLaunchpad.montra.launch.v1");

    IMontraFactory public immutable factory;
    ICerberusVault public immutable vault;
    /// @notice Share of every launched coin's creator fees that goes to `platform` (basis points; may be 0).
    uint16 public immutable platformShareBps;

    /// @notice Receives the platform share of the fees of coins launched from now on.
    address public platform;

    struct LaunchParams {
        string name;
        string symbol;
        string metadataURI;
        MontraProfile profile;
        uint256 configId; // Montra tier (fee level); must be quoted in the native coin
        uint256 devBuy; // native coin spent on the dev buy; msg.value must be exactly this plus Montra's launch fee
        uint256 minOut; // least coins the dev buy must return (0 when there is no dev buy)
        address devTo; // receives the dev buy (unused when devVault is set)
        bytes32 devVault; // CerberusVault account that receives the dev buy instead
        address feeTo; // creator side of Montra's fee splitter
    }

    /// @notice An XMSS signature together with the identity it claims to come from.
    struct PQSig {
        bytes32 seed;
        bytes32 root;
        uint32 leaf;
        bytes32[67] wots;
        bytes32[10] auth;
    }

    struct Coin {
        bytes32 identity;
        address creator; // the wallet that sent the launch transaction
        uint32 leaf;
        uint64 launchedAt;
        uint64 launchBlock; // Elysium (L2) block of the launch: one cheap eth_getLogs for the UI
        bytes32 poolId; // Montra's Uniswap v4 pool id
    }

    struct Identity {
        uint64 firstSeen;
        uint32 launches;
    }

    mapping(address token => Coin) public coins;
    address[] public allCoins;
    mapping(bytes32 identity => Identity) public identities;
    /// @notice One-time keys an identity has used: bit (leaf % 256) of word (leaf / 256).
    mapping(bytes32 identity => mapping(uint256 word => uint256 bits)) public usedLeaves;

    uint256 private _lock = 1;

    event Launched(
        address indexed token,
        bytes32 indexed identity,
        address indexed creator,
        uint32 leaf,
        string name,
        string symbol,
        string metadataURI,
        uint256 devBuy,
        uint256 devTokens
    );
    event Payees(address indexed token, address devTo, bytes32 devVault, address feeTo, address platform, uint16 platformShareBps);
    event Attested(
        address indexed token,
        bytes32 digest,
        bytes32 seed,
        bytes32 root,
        uint32 leaf,
        bytes32[67] wots,
        bytes32[10] auth
    );
    /// @notice Every signed field, so the digest can be rebuilt from the launch's logs alone.
    event Params(address indexed token, LaunchParams params);
    event IdentitySeen(bytes32 indexed identity, bytes32 seed, bytes32 root);
    event StrayRescued(address indexed to, uint256 amount);
    event PlatformChanged(address platform);

    error Locked();

    modifier nonReentrant() {
        if (_lock != 1) revert Locked();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(IMontraFactory factory_, ICerberusVault vault_, address platform_, uint16 platformShareBps_) {
        require(address(factory_).code.length != 0 && address(vault_).code.length != 0, "code");
        require(platform_ != address(0), "platform");
        require(platformShareBps_ < SHARES_TOTAL, "share");
        factory = factory_;
        vault = vault_;
        platform = platform_;
        platformShareBps = platformShareBps_;
    }

    // ---------------------------------------------------------------- launch

    /// @notice Verifies `s` over `launchDigest(...)`, burns `s.leaf`, then launches the coin through Montra's factory
    ///         with a dev buy of exactly `p.devBuy`, all in one transaction. `msg.value` must be `p.devBuy` plus
    ///         Montra's launch fee at that moment: if Montra changes its fee after signing, the call reverts instead
    ///         of quietly changing the size of the dev buy.
    function launch(LaunchParams calldata p, PQSig calldata s) external payable nonReentrant returns (address token) {
        require(p.feeTo != address(0), "feeTo");
        require(nativeQuote(p.configId), "quote");
        uint256 devBuy = p.devBuy;
        require(msg.value == devBuy + factory.launchFee(), "value");
        require(devBuy == 0 || p.devTo != address(0) || p.devVault != 0, "devTo");

        bytes32 id = identityOf(s.seed, s.root);
        bytes32 d = launchDigest(id, s.leaf, msg.sender, p);
        _verifyAndBurn(id, s, d);

        uint256 held = address(this).balance - msg.value;
        bytes32 poolId;
        (token, poolId) = factory.launch{value: msg.value}(_montra(p, id, s.leaf, devBuy));
        require(coins[token].launchedAt == 0 && token.code.length != 0, "token");

        uint256 devTokens = _balanceOf(token);
        if (devTokens != 0) {
            if (p.devVault != 0) {
                _call(token, abi.encodeWithSelector(0x095ea7b3, address(vault), devTokens)); // approve
                vault.deposit(p.devVault, token, devTokens);
            } else {
                _call(token, abi.encodeWithSelector(0xa9059cbb, p.devTo, devTokens)); // transfer
            }
        }
        uint256 back = address(this).balance - held; // anything Montra handed back
        if (back != 0) require(_sendETH(msg.sender, back), "refund");

        coins[token] = Coin(id, msg.sender, s.leaf, uint64(block.timestamp), _l2Block(), poolId);
        allCoins.push(token);
        Identity storage ident = identities[id];
        if (ident.firstSeen == 0) {
            ident.firstSeen = uint64(block.timestamp);
            emit IdentitySeen(id, s.seed, s.root);
        }
        ident.launches += 1;

        emit Launched(token, id, msg.sender, s.leaf, p.name, p.symbol, p.metadataURI, devBuy, devTokens);
        emit Payees(token, p.devTo, p.devVault, p.feeTo, platform, platformShareBps);
        emit Params(token, p);
        emit Attested(token, d, s.seed, s.root, s.leaf, s.wots, s.auth);
    }

    /// @notice What the creator's one-time key signs to launch: this chain, this contract, the identity and leaf, the
    ///         launching wallet, and the ABI encoding of every launch field (the dev buy amount included).
    function launchDigest(bytes32 identity, uint32 leaf, address creator, LaunchParams calldata p)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(LAUNCH_TAG, block.chainid, address(this), identity, leaf, creator, keccak256(abi.encode(p)))
        );
    }

    function _verifyAndBurn(bytes32 id, PQSig calldata s, bytes32 d) private {
        require(XMSS.rootOf(s.seed, s.leaf, d, s.wots, s.auth) == s.root, "signature");
        uint256 word = s.leaf >> 8;
        uint256 bit = 1 << (s.leaf & 255);
        uint256 used = usedLeaves[id][word];
        require(used & bit == 0, "leaf used");
        usedLeaves[id][word] = used | bit;
    }

    /// @dev The Montra call. Supply, salt, fee recipients, first buy and the (unused) permit are fixed here, so the
    ///      signature over `p` covers everything the creator can choose.
    function _montra(LaunchParams calldata p, bytes32 id, uint32 leaf, uint256 devBuy)
        private
        view
        returns (MontraLaunch memory m)
    {
        m.name = p.name;
        m.symbol = p.symbol;
        m.metadataURI = p.metadataURI;
        m.profile = p.profile;
        m.configId = p.configId;
        m.supply = SUPPLY;
        m.salt = saltOf(id, leaf);
        uint16 cut = platformShareBps;
        // Montra's splitter refuses the same address twice: a creator whose fee wallet IS the platform wallet
        // simply gets one recipient.
        if (cut == 0 || p.feeTo == platform) {
            m.feeRecipients = new address[](1);
            m.feeShares = new uint16[](1);
            m.feeRecipients[0] = p.feeTo;
            m.feeShares[0] = SHARES_TOTAL;
        } else {
            m.feeRecipients = new address[](2);
            m.feeShares = new uint16[](2);
            m.feeRecipients[0] = p.feeTo;
            m.feeShares[0] = SHARES_TOTAL - cut;
            m.feeRecipients[1] = platform;
            m.feeShares[1] = cut;
        }
        m.firstBuyAmount = devBuy;
        m.firstBuyMinOut = p.minOut;
    }

    function setPlatform(address platform_) external {
        require(msg.sender == platform, "platform");
        require(platform_ != address(0), "zero");
        platform = platform_;
        emit PlatformChanged(platform_);
    }

    /// @dev Montra hands back unspent value here.
    receive() external payable {}

    /// @notice Sends native coin that was sent to this contract by mistake to `platform`. Anyone may call it. A
    ///         launch never leaves a balance behind (refunds go back to the launcher in the same call), so whatever
    ///         sits here between launches belongs to no launch.
    function rescueStray() external nonReentrant {
        uint256 amount = address(this).balance;
        require(amount != 0, "nothing");
        address to = platform;
        require(_sendETH(to, amount), "send");
        emit StrayRescued(to, amount);
    }

    // ---------------------------------------------------------------- views

    function identityOf(bytes32 seed, bytes32 root) public pure returns (bytes32) {
        return keccak256(abi.encode(seed, root));
    }

    function saltOf(bytes32 identity, uint32 leaf) public pure returns (bytes32) {
        return keccak256(abi.encode(identity, leaf));
    }

    /// @notice Where `launch` will create the token for this identity, leaf and Montra tier.
    function tokenAddress(bytes32 identity, uint32 leaf, uint256 configId) external view returns (address) {
        return factory.predictTokenAddress(address(this), saltOf(identity, leaf), configId);
    }

    /// @notice True if Montra tier `configId` exists and is quoted in the native coin (HYPE).
    function nativeQuote(uint256 configId) public view returns (bool) {
        // getConfig(uint256) returns a 20-word static struct: word 1 = quote, word 19 = exists
        (bool ok, bytes memory ret) = address(factory).staticcall(abi.encodeWithSelector(0xa81b2f8d, configId));
        if (!ok || ret.length < 640) return false;
        address quote;
        bool exists;
        assembly ("memory-safe") {
            quote := mload(add(ret, 64))
            exists := mload(add(ret, 640))
        }
        return exists && quote == address(0);
    }

    function coinsCount() external view returns (uint256) {
        return allCoins.length;
    }

    function coinsSlice(uint256 from, uint256 count) external view returns (address[] memory out) {
        uint256 n = allCoins.length;
        if (from >= n) return out;
        if (count > n - from) count = n - from;
        out = new address[](count);
        for (uint256 i; i < count; ++i) out[i] = allCoins[from + i];
    }

    function isLeafUsed(bytes32 identity, uint32 leaf) external view returns (bool) {
        return usedLeaves[identity][leaf >> 8] & (1 << (leaf & 255)) != 0;
    }

    /// @notice The identity's whole one-time-key bitmap (1,024 bits).
    function leafBitmap(bytes32 identity) external view returns (uint256[4] memory words) {
        for (uint256 i; i < 4; ++i) words[i] = usedLeaves[identity][i];
    }

    // ---------------------------------------------------------------- internals

    /// @dev Elysium is an Arbitrum-style chain: `block.number` is the parent chain's block, the chain's own block
    ///      number comes from ArbSys. Falls back to `block.number` where ArbSys does not exist (local forks, where
    ///      the call can burn everything it is given, hence the gas cap).
    function _l2Block() private view returns (uint64) {
        (bool ok, bytes memory ret) = ARB_SYS.staticcall{gas: 30_000}(abi.encodeWithSelector(0xa3b1b31d)); // arbBlockNumber()
        if (ok && ret.length == 32) return uint64(abi.decode(ret, (uint256)));
        return uint64(block.number);
    }

    function _balanceOf(address token) private view returns (uint256 b) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        require(ok && ret.length >= 32, "balance");
        b = abi.decode(ret, (uint256));
    }

    /// @dev Success = call ok AND (no return data OR returned true).
    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        require(ok && (ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (bool)))), "token call");
    }

    /// @dev No returndata copy (return-bomb safe).
    function _sendETH(address to, uint256 amount) private returns (bool ok) {
        assembly ("memory-safe") {
            ok := call(gas(), to, amount, 0, 0, 0, 0)
        }
    }
}
