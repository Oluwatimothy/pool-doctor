// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {PoolDoctorLedger} from "../src/PoolDoctorLedger.sol";

/// @dev Stand-in for QoreChain's pqcKeyStatus precompile (0x..0a02).
contract MockKeyStatus {
    bool public registered = true;
    uint8 public alg = 1;
    bool public pop = true;
    uint256 public keyLen = 2592;
    bool public empty;

    function set(bool r, uint8 a, bool p, uint256 l, bool e) external {
        (registered, alg, pop, keyLen, empty) = (r, a, p, l, e);
    }

    fallback(bytes calldata) external returns (bytes memory) {
        if (empty) return "";
        return abi.encode(registered, alg, new bytes(keyLen), pop);
    }
}

/// @dev Stand-in for pqcVerify (0x..0a01): accepts exactly one (signature, message) pair.
contract MockVerify {
    bytes32 public goodSig;
    bytes32 public goodMsg;
    bool public empty;
    bytes public lastMessage;

    function expect(bytes calldata sig, bytes calldata message) external {
        goodSig = keccak256(sig);
        goodMsg = keccak256(message);
    }

    function setEmpty(bool e) external {
        empty = e;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (empty) return "";
        (, bytes memory sig, bytes memory message) = abi.decode(data[4:], (bytes, bytes, bytes));
        return abi.encode(keccak256(sig) == goodSig && keccak256(message) == goodMsg);
    }
}

contract PoolDoctorLedgerTest is Test {
    address constant VERIFY = 0x0000000000000000000000000000000000000a01;
    address constant STATUS = 0x0000000000000000000000000000000000000a02;
    address constant DOCTOR = address(0xD0C);

    PoolDoctorLedger ledger;
    MockVerify verifyMock;
    MockKeyStatus statusMock;

    uint32[] ids;
    uint8[] statuses;
    int64[] devs;
    bytes sig;

    function setUp() public {
        vm.etch(VERIFY, address(new MockVerify()).code);
        vm.etch(STATUS, address(new MockKeyStatus()).code);
        verifyMock = MockVerify(VERIFY);
        statusMock = MockKeyStatus(STATUS);
        statusMock.set(true, 1, true, 2592, false);

        ledger = new PoolDoctorLedger(DOCTOR, "qorechain-diana");

        ids = [uint32(1), 2, 3];
        statuses = [uint8(3), 0, 1];
        devs = [int64(13_400_000_000), -12, 250];
        sig = new bytes(4627);
        sig[0] = 0x42;
    }

    function _expectGood(uint64 round, uint64 height) internal {
        verifyMock.expect(sig, ledger.signedBytes(round, height, ids, statuses, devs));
    }

    // ------------------------------------------------------------- canonical text

    function test_roundText_isExactlyTheDocumentedFormat() public view {
        bytes memory got = ledger.roundText(7, 123456, ids, statuses, devs);
        assertEq(
            string(got),
            "pool-doctor/v1 round 7 height 123456\npool 1 CRITICAL 13400000000\npool 2 STABLE -12\npool 3 WATCH 250"
        );
    }

    function test_signedBytes_addsTheQoreSignDomain() public view {
        bytes memory got = ledger.signedBytes(7, 123456, ids, statuses, devs);
        bytes memory want = abi.encodePacked(
            "qorechain-msg-v1|qorechain-diana|", ledger.roundText(7, 123456, ids, statuses, devs)
        );
        assertEq(got, want);
    }

    function test_roundText_extremeNumbers() public {
        ids = [type(uint32).max];
        statuses = [uint8(4)];
        devs = [type(int64).min];
        assertEq(
            string(ledger.roundText(type(uint64).max, 0, ids, statuses, devs)),
            "pool-doctor/v1 round 18446744073709551615 height 0\npool 4294967295 FLATLINE -9223372036854775808"
        );
    }

    // ------------------------------------------------------------- happy path

    function test_certify_recordsEveryPool() public {
        _expectGood(1, 99);
        vm.warp(1_000);
        ledger.certify(1, 99, ids, statuses, devs, sig);

        PoolDoctorLedger.Checkup memory c = ledger.checkup(1);
        assertEq(c.status, 3);
        assertEq(c.deviationBps, 13_400_000_000);
        assertEq(c.round, 1);
        assertEq(c.height, 99);
        assertEq(c.issuedAt, 1_000);
        assertEq(ledger.lastRound(), 1);
        assertEq(ledger.knownPools().length, 3);
    }

    function test_certify_anyoneCanRelay() public {
        _expectGood(1, 99);
        vm.prank(address(0xBEEF));
        ledger.certify(1, 99, ids, statuses, devs, sig);
        assertEq(ledger.lastRound(), 1);
    }

    function test_isHealthy_onlyStableAndFresh() public {
        _expectGood(1, 99);
        vm.warp(10_000);
        ledger.certify(1, 99, ids, statuses, devs, sig);
        assertFalse(ledger.isHealthy(1, 3600)); // CRITICAL
        assertTrue(ledger.isHealthy(2, 3600)); // STABLE, fresh
        assertFalse(ledger.isHealthy(3, 3600)); // WATCH
        assertFalse(ledger.isHealthy(99, 3600)); // never certified
        vm.warp(10_000 + 3601);
        assertFalse(ledger.isHealthy(2, 3600)); // stale
    }

    // ------------------------------------------------------------- forgery and replay

    function test_revert_tamperedStatus() public {
        _expectGood(1, 99);
        statuses[0] = 0; // claim pool 1 is STABLE
        vm.expectRevert(PoolDoctorLedger.SignatureInvalid.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_tamperedDeviation() public {
        _expectGood(1, 99);
        devs[2] = 0;
        vm.expectRevert(PoolDoctorLedger.SignatureInvalid.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_otherSignature() public {
        _expectGood(1, 99);
        sig[1] = 0x01;
        vm.expectRevert(PoolDoctorLedger.SignatureInvalid.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_replaySameRound() public {
        _expectGood(1, 99);
        ledger.certify(1, 99, ids, statuses, devs, sig);
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.StaleRound.selector, uint64(1), uint64(1)));
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_olderRound() public {
        _expectGood(5, 99);
        ledger.certify(5, 99, ids, statuses, devs, sig);
        _expectGood(4, 99);
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.StaleRound.selector, uint64(4), uint64(5)));
        ledger.certify(4, 99, ids, statuses, devs, sig);
    }

    function test_revert_otherChainId() public {
        PoolDoctorLedger mainnetLedger = new PoolDoctorLedger(DOCTOR, "qorechain-vladi");
        _expectGood(1, 99); // signed for diana
        vm.expectRevert(PoolDoctorLedger.SignatureInvalid.selector);
        mainnetLedger.certify(1, 99, ids, statuses, devs, sig);
    }

    // ------------------------------------------------------------- key registry checks

    function test_revert_keyNotRegistered() public {
        statusMock.set(false, 1, true, 2592, false);
        _expectGood(1, 99);
        vm.expectRevert(PoolDoctorLedger.DoctorKeyNotTrusted.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_keyWithoutPossessionProof() public {
        statusMock.set(true, 1, false, 2592, false);
        _expectGood(1, 99);
        vm.expectRevert(PoolDoctorLedger.DoctorKeyNotTrusted.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_wrongAlgorithm() public {
        statusMock.set(true, 2, true, 2592, false);
        _expectGood(1, 99);
        vm.expectRevert(PoolDoctorLedger.DoctorKeyNotTrusted.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_wrongKeyLength() public {
        statusMock.set(true, 1, true, 1312, false);
        _expectGood(1, 99);
        vm.expectRevert(PoolDoctorLedger.DoctorKeyNotTrusted.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_keyStatusPrecompileInactive() public {
        statusMock.set(true, 1, true, 2592, true);
        _expectGood(1, 99);
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.PrecompileUnavailable.selector, STATUS));
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_verifyPrecompileInactive() public {
        _expectGood(1, 99);
        verifyMock.setEmpty(true);
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.PrecompileUnavailable.selector, VERIFY));
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    // ------------------------------------------------------------- input validation

    function test_revert_emptyRound() public {
        uint32[] memory e1;
        uint8[] memory e2;
        int64[] memory e3;
        vm.expectRevert(PoolDoctorLedger.EmptyRound.selector);
        ledger.certify(1, 99, e1, e2, e3, sig);
    }

    function test_revert_lengthMismatch() public {
        statuses.pop();
        vm.expectRevert(PoolDoctorLedger.LengthMismatch.selector);
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_badStatus() public {
        statuses[1] = 6;
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.BadStatus.selector, uint8(6)));
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_revert_badSignatureLength() public {
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.BadSignatureLength.selector, uint256(65)));
        ledger.certify(1, 99, ids, statuses, devs, new bytes(65));
    }

    function test_revert_tooManyPools() public {
        uint32[] memory a = new uint32[](65);
        uint8[] memory b = new uint8[](65);
        int64[] memory c = new int64[](65);
        vm.expectRevert(PoolDoctorLedger.TooManyPools.selector);
        ledger.certify(1, 99, a, b, c, sig);
    }

    // ------------------------------------------------------------- fuzz

    /// Any change to any field changes the signed bytes, so a signature never covers two rounds.
    function testFuzz_signedBytesBindEveryField(uint64 round, uint64 height, uint32 id, uint8 st, int64 dev) public {
        st = uint8(bound(st, 0, 5));
        uint32[] memory a = new uint32[](1);
        uint8[] memory b = new uint8[](1);
        int64[] memory c = new int64[](1);
        a[0] = id;
        b[0] = st;
        c[0] = dev;
        bytes memory base = ledger.signedBytes(round, height, a, b, c);

        c[0] = dev == type(int64).max ? dev - 1 : dev + 1;
        assertTrue(keccak256(ledger.signedBytes(round, height, a, b, c)) != keccak256(base));
        c[0] = dev;
        b[0] = st == 5 ? 4 : st + 1;
        assertTrue(keccak256(ledger.signedBytes(round, height, a, b, c)) != keccak256(base));
        b[0] = st;
        a[0] = id == type(uint32).max ? id - 1 : id + 1;
        assertTrue(keccak256(ledger.signedBytes(round, height, a, b, c)) != keccak256(base));
        a[0] = id;
        assertTrue(
            keccak256(ledger.signedBytes(round == type(uint64).max ? round - 1 : round + 1, height, a, b, c))
                != keccak256(base)
        );
    }

    function testFuzz_roundsMustIncrease(uint64 first, uint64 second) public {
        first = uint64(bound(first, 1, type(uint64).max));
        _expectGood(first, 1);
        ledger.certify(first, 1, ids, statuses, devs, sig);
        _expectGood(second, 1);
        if (second <= first) {
            vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.StaleRound.selector, second, first));
        }
        ledger.certify(second, 1, ids, statuses, devs, sig);
    }

    // ------------------------------------------------------------- more rounds

    event RoundCertified(uint64 indexed round, uint64 height, uint256 pools, bytes32 messageHash, address relayer);
    event PoolCertified(uint32 indexed poolId, uint8 status, int64 deviationBps, uint64 indexed round);

    function test_certify_emitsOneEventPerPoolAndOneForTheRound() public {
        _expectGood(1, 99);
        for (uint256 i; i < ids.length; i++) {
            vm.expectEmit(true, true, false, true, address(ledger));
            emit PoolCertified(ids[i], statuses[i], devs[i], 1);
        }
        vm.expectEmit(true, false, false, true, address(ledger));
        emit RoundCertified(1, 99, 3, keccak256(ledger.signedBytes(1, 99, ids, statuses, devs)), address(0xBEEF));
        vm.prank(address(0xBEEF));
        ledger.certify(1, 99, ids, statuses, devs, sig);
    }

    function test_nextRound_updatesCheckupsWithoutDuplicatingPools() public {
        _expectGood(1, 99);
        ledger.certify(1, 99, ids, statuses, devs, sig);

        // Round 5 (rounds may skip numbers, never go back): pool 1 is treated, pool 4 is new.
        ids = [uint32(1), 4];
        statuses = [uint8(0), 2];
        devs = [int64(-3), 900];
        _expectGood(5, 150);
        vm.warp(5_000);
        ledger.certify(5, 150, ids, statuses, devs, sig);

        PoolDoctorLedger.Checkup memory c = ledger.checkup(1);
        assertEq(c.status, 0);
        assertEq(c.deviationBps, -3);
        assertEq(c.round, 5);
        assertEq(ledger.checkup(2).round, 1); // untouched pools keep their last certificate
        assertEq(ledger.lastRound(), 5);
        uint32[] memory known = ledger.knownPools();
        assertEq(known.length, 4);
        assertEq(known[3], 4);
        assertTrue(ledger.isHealthy(1, 60));
    }

    function test_statusName_coversEveryStatusAndRejectsTheRest() public {
        string[6] memory names = ["STABLE", "WATCH", "FEVER", "CRITICAL", "FLATLINE", "UNKNOWN"];
        for (uint8 s; s < 6; s++) assertEq(ledger.statusName(s), names[s]);
        vm.expectRevert(abi.encodeWithSelector(PoolDoctorLedger.BadStatus.selector, uint8(6)));
        ledger.statusName(6);
    }

    function test_neverCertifiedPool_readsEmpty() public view {
        PoolDoctorLedger.Checkup memory c = ledger.checkup(42);
        assertEq(c.round, 0);
        assertEq(c.issuedAt, 0);
        assertEq(ledger.knownPools().length, 0);
    }
}
