import { parseAbi } from 'viem';

/** Human-readable ABIs mirroring contracts/src/*.sol */
export const proofRegistryAbi = parseAbi([
  'struct Anchor { address owner; uint64 timestamp; uint8 mode; uint8 flags; uint64 blockNumber; uint64 metadataBlock; bytes32 identity; }',
  'function updateMetadata(bytes32 commitment, bytes encryptedMetadata)',
  'event MetadataUpdated(bytes32 indexed commitment, address indexed owner, bytes encryptedMetadata)',
  'error NotOwner()',
  'error UnknownAnchor(bytes32 commitment)',
  'function anchor(bytes32 commitment, uint8 mode, uint8 flags, bytes encryptedMetadata)',
  'function anchorMany(bytes32[] commitments, uint8[] modes, uint8[] flags, bytes[] encryptedMetadata)',
  'function getAnchor(bytes32 commitment) view returns (Anchor)',
  'function anchorCount(address owner) view returns (uint256)',
  'function anchorsOf(address owner, uint256 offset, uint256 limit) view returns (bytes32[])',
  'function computeCommitment(address owner, bytes32 salt, bytes32 fileHash) pure returns (bytes32)',
  'function verify(address owner, bytes32 salt, bytes32 fileHash) view returns (bool exists, Anchor record)',
  'function verifyInBatch(address owner, bytes32 salt, bytes32 fileHash, bytes32[] proof) view returns (bool exists, bytes32 root, Anchor record)',
  'event Anchored(bytes32 indexed commitment, address indexed owner, uint8 mode, uint8 flags, bytes32 identity, bytes encryptedMetadata)',
  'error AlreadyAnchored(bytes32 commitment)',
  'error ZeroCommitment()',
  'error InvalidMode(uint8 mode)',
  'error MetadataTooLarge(uint256 size)',
]);

export const accessGrantsAbi = parseAbi([
  'struct Grant { address grantor; uint64 createdAt; uint64 expiresAt; bool revoked; }',
  'function createGrant(bytes32 grantId, uint64 expiresAt)',
  'function revoke(bytes32 grantId)',
  'function getGrant(bytes32 grantId) view returns (Grant)',
  'function isActive(bytes32 grantId, address expectedGrantor) view returns (bool)',
  'error GrantExists(bytes32 grantId)',
  'error ExpiryInPast(uint64 expiresAt)',
  'error NotGrantor()',
  'error AlreadyRevoked(bytes32 grantId)',
]);

export const keyringRegistryAbi = parseAbi([
  'function setKeyring(bytes encryptedKeyring)',
  'function keyringOf(address account) view returns (bytes)',
  'function keyringVersion(address account) view returns (uint64)',
]);

export const identityRegistryAbi = parseAbi([
  'function link(bytes proof) returns (bytes32)',
  'function unlink()',
  'function nullifierOf(address account) view returns (bytes32)',
  'function verifiedAt(address account) view returns (uint64)',
  'error NullifierLinkedElsewhere(address account)',
  'error InvalidNullifier()',
]);
