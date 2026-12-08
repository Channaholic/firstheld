// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IIdentityLookup} from "./interfaces/IIdentityVerifier.sol";

/// @title ProofRegistry
/// @notice Append-only proof-of-existence registry.
///
///         A client computes, locally:
///             fileHash   = SHA-256(file bytes)
///             commitment = SHA-256("FIRSTHELD-v1" || owner || salt || fileHash)
///         and anchors only `commitment`. The file never leaves the device (hash-only mode) or
///         leaves it only encrypted (vault mode).
///
///         - The owner address is inside the commitment, so copying a commitment from the
///           mempool and anchoring it under another address proves nothing for the copier.
///         - The random 32-byte salt prevents "confirmation of a file" attacks (anyone holding a
///           candidate file could otherwise test whether you anchored it). A zero salt is allowed
///           for deliberately public proofs.
///         - `mode = BATCH` anchors a Merkle root over many commitments (folder proofs).
///
///         `flags` are CLIENT-REPORTED hints (e.g. "PDF contained a signature") and are not
///         verified by this contract. The identity nullifier, by contrast, is read on-chain from
///         the IdentityRegistry at anchoring time.
///
///         There is no admin, no upgradeability and no way to delete an anchor.
contract ProofRegistry {
    uint8 public constant MODE_HASH_ONLY = 0;
    uint8 public constant MODE_VAULT = 1;
    uint8 public constant MODE_BATCH = 2;

    bytes public constant DOMAIN = "FIRSTHELD-v1";
    /// @notice Hard cap for encrypted metadata emitted in events (bytes).
    uint256 public constant MAX_METADATA = 4096;

    struct Anchor {
        address owner; // 20 bytes  ┐
        uint64 timestamp; // 8 bytes ├ slot 0
        uint8 mode; // 1 byte        │
        uint8 flags; // 1 byte       ┘
        uint64 blockNumber; //         slot 1 ┐
        uint64 metadataBlock; //               ┘ block of the latest metadata event
        bytes32 identity; //           slot 2 (nullifier of owner at anchoring time, or 0)
    }

    IIdentityLookup public immutable identityRegistry;

    mapping(bytes32 commitment => Anchor) private _anchors;
    mapping(address owner => bytes32[]) private _anchorsOf;

    /// @dev `encryptedMetadata` is opaque ciphertext produced client-side (AES-256-GCM, padded).
    event Anchored(
        bytes32 indexed commitment,
        address indexed owner,
        uint8 mode,
        uint8 flags,
        bytes32 identity,
        bytes encryptedMetadata
    );

    /// @dev Re-encryption / storage migration: new encrypted metadata for an existing anchor.
    ///      The anchor itself (owner, timestamp, mode) never changes.
    event MetadataUpdated(bytes32 indexed commitment, address indexed owner, bytes encryptedMetadata);

    error NotOwner();
    error UnknownAnchor(bytes32 commitment);
    error ZeroCommitment();
    error InvalidMode(uint8 mode);
    error AlreadyAnchored(bytes32 commitment);
    error MetadataTooLarge(uint256 size);

    /// @param identityRegistry_ may be address(0) to disable identity stamping.
    constructor(IIdentityLookup identityRegistry_) {
        identityRegistry = identityRegistry_;
    }

    // ------------------------------------------------------------------ writes

    function anchor(bytes32 commitment, uint8 mode, uint8 flags, bytes calldata encryptedMetadata) external {
        _anchor(commitment, mode, flags, encryptedMetadata);
    }

    /// @notice Anchor several independent commitments in one transaction.
    function anchorMany(
        bytes32[] calldata commitments,
        uint8[] calldata modes,
        uint8[] calldata flags,
        bytes[] calldata encryptedMetadata
    ) external {
        uint256 n = commitments.length;
        require(modes.length == n && flags.length == n && encryptedMetadata.length == n, "length mismatch");
        for (uint256 i; i < n; ++i) {
            _anchor(commitments[i], modes[i], flags[i], encryptedMetadata[i]);
        }
    }

    function _anchor(bytes32 commitment, uint8 mode, uint8 flags, bytes calldata encryptedMetadata) private {
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (mode > MODE_BATCH) revert InvalidMode(mode);
        if (encryptedMetadata.length > MAX_METADATA) revert MetadataTooLarge(encryptedMetadata.length);
        if (_anchors[commitment].owner != address(0)) revert AlreadyAnchored(commitment);

        bytes32 identity;
        if (address(identityRegistry) != address(0)) {
            identity = identityRegistry.nullifierOf(msg.sender);
        }

        _anchors[commitment] = Anchor({
            owner: msg.sender,
            timestamp: uint64(block.timestamp),
            mode: mode,
            flags: flags,
            blockNumber: uint64(block.number),
            metadataBlock: uint64(block.number),
            identity: identity
        });
        _anchorsOf[msg.sender].push(commitment);

        emit Anchored(commitment, msg.sender, mode, flags, identity, encryptedMetadata);
    }

    /// @notice Replace the encrypted metadata of an anchor you own (e.g. after key rotation or
    ///         moving the ciphertext to another storage provider). History stays on-chain.
    function updateMetadata(bytes32 commitment, bytes calldata encryptedMetadata) external {
        Anchor storage a = _anchors[commitment];
        if (a.owner == address(0)) revert UnknownAnchor(commitment);
        if (a.owner != msg.sender) revert NotOwner();
        if (encryptedMetadata.length > MAX_METADATA) revert MetadataTooLarge(encryptedMetadata.length);
        a.metadataBlock = uint64(block.number);
        emit MetadataUpdated(commitment, msg.sender, encryptedMetadata);
    }

    // ------------------------------------------------------------------- reads

    function getAnchor(bytes32 commitment) external view returns (Anchor memory) {
        return _anchors[commitment];
    }

    function anchorCount(address owner) external view returns (uint256) {
        return _anchorsOf[owner].length;
    }

    /// @notice Paginated list of an owner's commitments (oldest first).
    function anchorsOf(address owner, uint256 offset, uint256 limit) external view returns (bytes32[] memory page) {
        bytes32[] storage all = _anchorsOf[owner];
        if (offset >= all.length) return new bytes32[](0);
        uint256 end = offset + limit;
        if (end > all.length) end = all.length;
        page = new bytes32[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    /// @notice The commitment scheme, exposed so anyone can recompute it with `cast call`.
    function computeCommitment(address owner, bytes32 salt, bytes32 fileHash) public pure returns (bytes32) {
        return sha256(abi.encodePacked(DOMAIN, owner, salt, fileHash));
    }

    /// @notice Independent verification: was `fileHash` (with `salt`) anchored by `owner`?
    function verify(address owner, bytes32 salt, bytes32 fileHash)
        external
        view
        returns (bool exists, Anchor memory record)
    {
        record = _anchors[computeCommitment(owner, salt, fileHash)];
        exists = record.owner == owner && owner != address(0);
    }

    /// @notice Verify a file that was anchored as part of a batch (Merkle root).
    /// @dev    Leaves are commitments. Inner nodes are SHA-256(min(a,b) || max(a,b)) — sorted pairs,
    ///         so proofs need no left/right flags.
    function verifyInBatch(address owner, bytes32 salt, bytes32 fileHash, bytes32[] calldata proof)
        external
        view
        returns (bool exists, bytes32 root, Anchor memory record)
    {
        bytes32 node = computeCommitment(owner, salt, fileHash);
        for (uint256 i; i < proof.length; ++i) {
            bytes32 sib = proof[i];
            node = node < sib ? sha256(abi.encodePacked(node, sib)) : sha256(abi.encodePacked(sib, node));
        }
        root = node;
        record = _anchors[root];
        exists = record.owner == owner && owner != address(0) && record.mode == MODE_BATCH;
    }
}
