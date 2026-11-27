// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title PoolDoctorLedger
/// @notice Public, post-quantum signed health certificates for QoreChain's native AMM pools.
///
/// Every round, the Pool Doctor diagnoses each pool off chain and signs ONE ML-DSA-87
/// message (QoreSign message-signing-v1) that lists every pool's status. Anyone may relay
/// that round here. The contract rebuilds the exact signed text from the round's fields,
/// reads the doctor's ML-DSA-87 key from QoreChain's key registry (pqcKeyStatus, 0x..0a02)
/// and verifies the signature with pqcVerify (0x..0a01). Nothing classical is trusted:
/// a leaked secp256k1 key of the doctor or of the relayer cannot forge a certificate.
///
/// Other contracts can ask `isHealthy(poolId, maxAge)` before they trade against a pool.
///
/// No owner, no admin, no upgrade, no pause.
contract PoolDoctorLedger {
    // ---------------------------------------------------------------- constants

    address internal constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address internal constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;

    /// @dev Algorithm id the key registry uses for ML-DSA-87.
    uint8 internal constant ALG_ML_DSA_87 = 1;
    uint256 internal constant ML_DSA_87_PUBKEY_LEN = 2592;
    uint256 internal constant ML_DSA_87_SIG_LEN = 4627;

    /// @dev A round may certify at most this many pools (bounds gas and message size).
    uint256 public constant MAX_POOLS_PER_ROUND = 64;

    /// @notice Diagnoses, in order of severity.
    uint8 public constant STABLE = 0; //    |deviation| < 1 %
    uint8 public constant WATCH = 1; //     1 % .. 5 %
    uint8 public constant FEVER = 2; //     5 % .. 25 %
    uint8 public constant CRITICAL = 3; //  > 25 %
    uint8 public constant FLATLINE = 4; //  a side is dust: the pool's price means nothing
    uint8 public constant UNKNOWN = 5; //   no second opinion exists for this pair

    // ---------------------------------------------------------------- storage

    struct Checkup {
        uint8 status;
        int64 deviationBps; // pool price vs. consensus price, in basis points (+ = pool overprices token A)
        uint64 round;
        uint64 height; // native block height the diagnosis was read at
        uint64 issuedAt; // timestamp of the block that recorded it
    }

    /// @notice The doctor whose ML-DSA-87 key signs every round (EVM form of its qor1 address).
    address public immutable doctor;

    /// @notice Chain id bound into every signed message, e.g. "qorechain-diana".
    string public chainId;

    /// @notice Last accepted round. Rounds must strictly increase (replay protection).
    uint64 public lastRound;

    mapping(uint32 => Checkup) internal _checkups;
    uint32[] internal _knownPools;
    mapping(uint32 => bool) internal _isKnown;

    // ---------------------------------------------------------------- events

    event RoundCertified(uint64 indexed round, uint64 height, uint256 pools, bytes32 messageHash, address relayer);
    event PoolCertified(uint32 indexed poolId, uint8 status, int64 deviationBps, uint64 indexed round);

    // ---------------------------------------------------------------- errors

    error EmptyRound();
    error TooManyPools();
    error LengthMismatch();
    error BadStatus(uint8 status);
    error StaleRound(uint64 round, uint64 lastRound);
    error BadSignatureLength(uint256 length);
    error DoctorKeyNotTrusted();
    error PrecompileUnavailable(address precompile);
    error SignatureInvalid();

    constructor(address doctor_, string memory chainId_) {
        require(doctor_ != address(0), "doctor");
        require(bytes(chainId_).length != 0, "chain");
        doctor = doctor_;
        chainId = chainId_;
    }

    // ---------------------------------------------------------------- write

    /// @notice Record one signed round. Callable by anyone: only the doctor's ML-DSA-87 key can sign it.
    function certify(
        uint64 round,
        uint64 height,
        uint32[] calldata poolIds,
        uint8[] calldata statuses,
        int64[] calldata deviationsBps,
        bytes calldata signature
    ) external {
        uint256 n = poolIds.length;
        if (n == 0) revert EmptyRound();
        if (n > MAX_POOLS_PER_ROUND) revert TooManyPools();
        if (statuses.length != n || deviationsBps.length != n) revert LengthMismatch();
        if (round <= lastRound) revert StaleRound(round, lastRound);
        if (signature.length != ML_DSA_87_SIG_LEN) revert BadSignatureLength(signature.length);
        for (uint256 i; i < n; ++i) {
            if (statuses[i] > UNKNOWN) revert BadStatus(statuses[i]);
        }

        bytes memory message = signedBytes(round, height, poolIds, statuses, deviationsBps);
        _verifyDoctor(message, signature);

        lastRound = round;
        uint64 nowTs = uint64(block.timestamp);
        for (uint256 i; i < n; ++i) {
            uint32 id = poolIds[i];
            _checkups[id] = Checkup(statuses[i], deviationsBps[i], round, height, nowTs);
            if (!_isKnown[id]) {
                _isKnown[id] = true;
                _knownPools.push(id);
            }
            emit PoolCertified(id, statuses[i], deviationsBps[i], round);
        }
        emit RoundCertified(round, height, n, keccak256(message), msg.sender);
    }

    // ---------------------------------------------------------------- read

    function checkup(uint32 poolId) external view returns (Checkup memory) {
        return _checkups[poolId];
    }

    function knownPools() external view returns (uint32[] memory) {
        return _knownPools;
    }

    /// @notice True when the pool's last certificate says STABLE and is at most `maxAge` seconds old.
    function isHealthy(uint32 poolId, uint64 maxAge) external view returns (bool) {
        Checkup memory c = _checkups[poolId];
        if (c.round == 0 || c.status != STABLE) return false;
        return block.timestamp - c.issuedAt <= maxAge;
    }

    /// @notice The exact bytes the doctor signs: "qorechain-msg-v1|<chainId>|" followed by the round text.
    /// Exposed so any client can check that what it signs is what this contract verifies.
    function signedBytes(
        uint64 round,
        uint64 height,
        uint32[] calldata poolIds,
        uint8[] calldata statuses,
        int64[] calldata deviationsBps
    ) public view returns (bytes memory) {
        return abi.encodePacked("qorechain-msg-v1|", chainId, "|", roundText(round, height, poolIds, statuses, deviationsBps));
    }

    /// @notice The human-readable round text (the `data` of QoreSign message-signing-v1).
    ///
    ///   pool-doctor/v1 round <round> height <height>
    ///   pool <id> <STATUS> <deviation_bps>
    ///   ...
    function roundText(
        uint64 round,
        uint64 height,
        uint32[] calldata poolIds,
        uint8[] calldata statuses,
        int64[] calldata deviationsBps
    ) public pure returns (bytes memory text) {
        text = abi.encodePacked("pool-doctor/v1 round ", _u(round), " height ", _u(height));
        for (uint256 i; i < poolIds.length; ++i) {
            text = abi.encodePacked(
                text, "\npool ", _u(poolIds[i]), " ", statusName(statuses[i]), " ", _i(deviationsBps[i])
            );
        }
    }

    function statusName(uint8 s) public pure returns (string memory) {
        if (s == STABLE) return "STABLE";
        if (s == WATCH) return "WATCH";
        if (s == FEVER) return "FEVER";
        if (s == CRITICAL) return "CRITICAL";
        if (s == FLATLINE) return "FLATLINE";
        if (s == UNKNOWN) return "UNKNOWN";
        revert BadStatus(s);
    }

    // ---------------------------------------------------------------- internal

    function _verifyDoctor(bytes memory message, bytes calldata signature) internal view {
        (bool ok, bytes memory ret) =
            PQC_KEY_STATUS.staticcall(abi.encodeWithSignature("pqcKeyStatus(address)", doctor));
        // A precompile that is not active answers with empty data: never read that as "registered".
        if (!ok || ret.length < 128) revert PrecompileUnavailable(PQC_KEY_STATUS);
        (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven) =
            abi.decode(ret, (bool, uint8, bytes, bool));
        if (!registered || algorithmId != ALG_ML_DSA_87 || !possessionProven || pubkey.length != ML_DSA_87_PUBKEY_LEN)
        {
            revert DoctorKeyNotTrusted();
        }

        (ok, ret) = PQC_VERIFY.staticcall(abi.encodeWithSignature("pqcVerify(bytes,bytes,bytes)", pubkey, signature, message));
        if (!ok || ret.length < 32) revert PrecompileUnavailable(PQC_VERIFY);
        if (!abi.decode(ret, (bool))) revert SignatureInvalid();
    }

    function _u(uint256 v) internal pure returns (bytes memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 t = v; t != 0; t /= 10) ++len;
        bytes memory b = new bytes(len);
        while (v != 0) {
            b[--len] = bytes1(uint8(48 + v % 10));
            v /= 10;
        }
        return b;
    }

    function _i(int64 v) internal pure returns (bytes memory) {
        if (v >= 0) return _u(uint64(v));
        // -(type(int64).min) overflows int64; widen first.
        return abi.encodePacked("-", _u(uint256(-int256(v))));
    }
}
