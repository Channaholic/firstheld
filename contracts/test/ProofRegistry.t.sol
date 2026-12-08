// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProofRegistry} from "../src/ProofRegistry.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {MockIdentityVerifier} from "../src/dev/MockIdentityVerifier.sol";
import {IIdentityLookup} from "../src/interfaces/IIdentityVerifier.sol";

/// NOTE: never pass `registry.someView()` as an argument right after `vm.prank` — the prank is
/// consumed by that nested external call. Compute values first, then prank.
contract ProofRegistryTest is Test {
    ProofRegistry registry;
    IdentityRegistry identity;

    address alice = makeAddr("alice");
    address mallory = makeAddr("mallory");

    bytes32 constant SALT = bytes32(uint256(0xA11CE));
    bytes32 constant FILE_HASH = keccak256("some file bytes"); // any 32 bytes stand in for a SHA-256

    event Anchored(
        bytes32 indexed commitment,
        address indexed owner,
        uint8 mode,
        uint8 flags,
        bytes32 identity,
        bytes encryptedMetadata
    );

    function setUp() public {
        identity = new IdentityRegistry(new MockIdentityVerifier());
        registry = new ProofRegistry(IIdentityLookup(address(identity)));
        vm.warp(1_765_000_000);
        vm.roll(100);
    }

    // ------------------------------------------------------------ commitment scheme

    /// Cross-language test vector, shared with app/test/commitment.test.ts.
    function test_commitment_matchesClientVector() public view {
        address owner = 0x1111111111111111111111111111111111111111;
        bytes32 salt = bytes32(0x2222222222222222222222222222222222222222222222222222222222222222);
        bytes32 fileHash = sha256("hello");
        assertEq(fileHash, 0x2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824);
        assertEq(
            registry.computeCommitment(owner, salt, fileHash),
            0xf057cb558b0d60a4003a980e9d661ff4801951ec0e49f413be5bcfd0a8e718a0
        );
    }

    function testFuzz_commitment_bindsOwner(address a, address b, bytes32 salt, bytes32 h) public view {
        vm.assume(a != b);
        assertTrue(registry.computeCommitment(a, salt, h) != registry.computeCommitment(b, salt, h));
    }

    // ------------------------------------------------------------------- anchoring

    function test_anchor_storesRecordAndEmits() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        bytes memory meta = hex"deadbeef";

        vm.expectEmit(true, true, false, true, address(registry));
        emit Anchored(c, alice, 0, 3, bytes32(0), meta);

        vm.prank(alice);
        registry.anchor(c, 0, 3, meta);

        ProofRegistry.Anchor memory a = registry.getAnchor(c);
        assertEq(a.owner, alice);
        assertEq(a.timestamp, 1_765_000_000);
        assertEq(a.blockNumber, 100);
        assertEq(a.metadataBlock, 100);
        assertEq(a.mode, 0);
        assertEq(a.flags, 3);
        assertEq(a.identity, bytes32(0));
        assertEq(registry.anchorCount(alice), 1);
    }

    function test_anchor_revertsOnDuplicate() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.startPrank(alice);
        registry.anchor(c, 0, 0, "");
        vm.expectRevert(abi.encodeWithSelector(ProofRegistry.AlreadyAnchored.selector, c));
        registry.anchor(c, 1, 0, "");
        vm.stopPrank();
    }

    function test_anchor_keepsFirstTimestamp() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 0, 0, "");
        vm.warp(block.timestamp + 365 days);
        vm.prank(alice);
        vm.expectRevert();
        registry.anchor(c, 0, 0, "");
        assertEq(registry.getAnchor(c).timestamp, 1_765_000_000);
    }

    function test_anchor_revertsOnZeroCommitment() public {
        vm.expectRevert(ProofRegistry.ZeroCommitment.selector);
        registry.anchor(bytes32(0), 0, 0, "");
    }

    function test_anchor_revertsOnInvalidMode() public {
        vm.expectRevert(abi.encodeWithSelector(ProofRegistry.InvalidMode.selector, uint8(3)));
        registry.anchor(bytes32(uint256(1)), 3, 0, "");
    }

    function test_anchor_revertsOnOversizedMetadata() public {
        bytes memory big = new bytes(registry.MAX_METADATA() + 1);
        vm.expectRevert(abi.encodeWithSelector(ProofRegistry.MetadataTooLarge.selector, big.length));
        registry.anchor(bytes32(uint256(1)), 0, 0, big);
    }

    function test_anchor_stampsIdentityNullifier() public {
        bytes32 nullifier = keccak256("scope-specific nullifier");
        vm.startPrank(alice);
        identity.link(abi.encode(alice, nullifier));
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        registry.anchor(c, 0, 0, "");
        vm.stopPrank();
        assertEq(registry.getAnchor(c).identity, nullifier);
    }

    function test_anchor_worksWithoutIdentityRegistry() public {
        ProofRegistry bare = new ProofRegistry(IIdentityLookup(address(0)));
        vm.prank(alice);
        bare.anchor(bytes32(uint256(42)), 1, 0, "");
        assertEq(bare.getAnchor(bytes32(uint256(42))).owner, alice);
    }

    function test_anchorMany() public {
        bytes32[] memory cs = new bytes32[](3);
        uint8[] memory modes = new uint8[](3);
        uint8[] memory flags = new uint8[](3);
        bytes[] memory metas = new bytes[](3);
        for (uint256 i; i < 3; ++i) {
            cs[i] = registry.computeCommitment(alice, bytes32(i), FILE_HASH);
            modes[i] = uint8(i % 2);
        }
        vm.prank(alice);
        registry.anchorMany(cs, modes, flags, metas);
        assertEq(registry.anchorCount(alice), 3);
        assertEq(registry.getAnchor(cs[1]).mode, 1);
    }

    function test_anchorMany_revertsOnLengthMismatch() public {
        vm.expectRevert(bytes("length mismatch"));
        registry.anchorMany(new bytes32[](2), new uint8[](1), new uint8[](2), new bytes[](2));
    }

    function test_anchorsOf_paginates() public {
        vm.startPrank(alice);
        for (uint256 i; i < 5; ++i) {
            registry.anchor(bytes32(i + 1), 0, 0, "");
        }
        vm.stopPrank();
        bytes32[] memory page = registry.anchorsOf(alice, 1, 2);
        assertEq(page.length, 2);
        assertEq(page[0], bytes32(uint256(2)));
        assertEq(page[1], bytes32(uint256(3)));
        assertEq(registry.anchorsOf(alice, 4, 10).length, 1);
        assertEq(registry.anchorsOf(alice, 5, 10).length, 0);
        assertEq(registry.anchorsOf(mallory, 0, 10).length, 0);
    }

    // --------------------------------------------------------------- metadata update

    event MetadataUpdated(bytes32 indexed commitment, address indexed owner, bytes encryptedMetadata);

    function test_updateMetadata_ownerOnly_keepsAnchor() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 1, 0, hex"01");
        vm.roll(200);
        vm.warp(block.timestamp + 30 days);

        vm.prank(mallory);
        vm.expectRevert(ProofRegistry.NotOwner.selector);
        registry.updateMetadata(c, hex"02");

        vm.expectEmit(true, true, false, true, address(registry));
        emit MetadataUpdated(c, alice, hex"02");
        vm.prank(alice);
        registry.updateMetadata(c, hex"02");

        ProofRegistry.Anchor memory a = registry.getAnchor(c);
        assertEq(a.metadataBlock, 200);
        assertEq(a.blockNumber, 100);
        assertEq(a.timestamp, 1_765_000_000); // proof time unchanged
        assertEq(a.owner, alice);
    }

    function test_updateMetadata_unknownAndOversized() public {
        vm.expectRevert(abi.encodeWithSelector(ProofRegistry.UnknownAnchor.selector, bytes32(uint256(9))));
        registry.updateMetadata(bytes32(uint256(9)), "");
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 1, 0, "");
        bytes memory big = new bytes(registry.MAX_METADATA() + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ProofRegistry.MetadataTooLarge.selector, big.length));
        registry.updateMetadata(c, big);
    }

    // ------------------------------------------------------------------ verification

    function test_verify_trueForOwnerSaltAndHash() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 0, 0, "");
        (bool ok, ProofRegistry.Anchor memory a) = registry.verify(alice, SALT, FILE_HASH);
        assertTrue(ok);
        assertEq(a.owner, alice);
    }

    function test_verify_falseForWrongSaltHashOrOwner() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 0, 0, "");
        (bool ok1,) = registry.verify(alice, bytes32(0), FILE_HASH);
        (bool ok2,) = registry.verify(alice, SALT, bytes32(uint256(FILE_HASH) ^ 1));
        (bool ok3,) = registry.verify(mallory, SALT, FILE_HASH);
        (bool ok4,) = registry.verify(address(0), SALT, FILE_HASH);
        assertFalse(ok1 || ok2 || ok3 || ok4);
    }

    /// Mallory copies Alice's pending commitment from the mempool and anchors it first.
    /// Because the owner is part of the commitment, Mallory gains nothing: the copied
    /// commitment cannot be opened under Mallory's address.
    function test_frontRunning_copiedCommitmentDoesNotVerifyForCopier() public {
        bytes32 aliceCommitment = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(mallory);
        registry.anchor(aliceCommitment, 0, 0, "");

        (bool malloryOk,) = registry.verify(mallory, SALT, FILE_HASH);
        assertFalse(malloryOk);
        // ...and it does not verify as Alice's either (owner recorded is Mallory),
        // so Alice simply re-anchors with a fresh salt.
        (bool aliceOk,) = registry.verify(alice, SALT, FILE_HASH);
        assertFalse(aliceOk);
        bytes32 fresh = bytes32(uint256(SALT) + 1);
        bytes32 freshCommitment = registry.computeCommitment(alice, fresh, FILE_HASH);
        vm.prank(alice);
        registry.anchor(freshCommitment, 0, 0, "");
        (aliceOk,) = registry.verify(alice, fresh, FILE_HASH);
        assertTrue(aliceOk);
    }

    // ---------------------------------------------------------------- batch (Merkle)

    function _hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? sha256(abi.encodePacked(a, b)) : sha256(abi.encodePacked(b, a));
    }

    /// Builds a 3-leaf batch for alice; returns file hashes, proofs and the anchored root.
    function _anchorThreeLeafBatch()
        internal
        returns (bytes32[3] memory h, bytes32[] memory p0, bytes32[] memory p2, bytes32 root)
    {
        h[0] = sha256("file-0");
        h[1] = sha256("file-1");
        h[2] = sha256("file-2");
        bytes32 l1 = registry.computeCommitment(alice, SALT, h[1]);
        bytes32 l2 = registry.computeCommitment(alice, SALT, h[2]);
        bytes32 n01 = _hashPair(registry.computeCommitment(alice, SALT, h[0]), l1);
        root = _hashPair(n01, l2); // odd leaf is promoted unchanged

        uint8 batchMode = registry.MODE_BATCH();
        vm.prank(alice);
        registry.anchor(root, batchMode, 0, "");

        p0 = new bytes32[](2);
        p0[0] = l1;
        p0[1] = l2;
        p2 = new bytes32[](1);
        p2[0] = n01;
    }

    function test_verifyInBatch_threeLeaves() public {
        (bytes32[3] memory h, bytes32[] memory p0, bytes32[] memory p2, bytes32 root) = _anchorThreeLeafBatch();

        (bool ok0, bytes32 r0,) = registry.verifyInBatch(alice, SALT, h[0], p0);
        assertTrue(ok0);
        assertEq(r0, root);

        (bool ok2,,) = registry.verifyInBatch(alice, SALT, h[2], p2);
        assertTrue(ok2);
    }

    function test_verifyInBatch_rejectsForeignFileAndWrongOwner() public {
        (bytes32[3] memory h, bytes32[] memory p0,,) = _anchorThreeLeafBatch();
        (bool bad,,) = registry.verifyInBatch(alice, SALT, sha256("not in batch"), p0);
        assertFalse(bad);
        (bool wrongOwner,,) = registry.verifyInBatch(mallory, SALT, h[0], p0);
        assertFalse(wrongOwner);
    }

    function test_verifyInBatch_rejectsNonBatchAnchor() public {
        bytes32 c = registry.computeCommitment(alice, SALT, FILE_HASH);
        vm.prank(alice);
        registry.anchor(c, 0, 0, "");
        (bool ok,,) = registry.verifyInBatch(alice, SALT, FILE_HASH, new bytes32[](0));
        assertFalse(ok);
    }
}
