// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ZKPassportIdentityVerifier} from "../src/identity/ZKPassportIdentityVerifier.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {
    BoundData,
    IZKPassportHelper,
    IZKPassportRootVerifier,
    NullifierType,
    ProofVerificationData,
    ProofVerificationParams,
    ServiceConfig
} from "../src/identity/ZKPassportTypes.sol";

contract MockHelper is IZKPassportHelper {
    address public sender;
    uint256 public chainId;
    bool public scopesOk = true;
    NullifierType public nType = NullifierType.SALTED_NULLIFIER;
    uint256 public method = 101;

    function set(address s, uint256 c, bool ok, NullifierType t, uint256 m) external {
        (sender, chainId, scopesOk, nType, method) = (s, c, ok, t, m);
    }

    function getBoundData(bytes calldata) external view returns (BoundData memory) {
        return BoundData(sender, chainId, "");
    }

    function verifyScopes(bytes32[] calldata, string calldata d, string calldata s) external view returns (bool) {
        return
            scopesOk && keccak256(bytes(d)) == keccak256("vault.example")
                && keccak256(bytes(s)) == keccak256("idlink-v1");
    }

    function getNullifierType(bytes32[] calldata) external view returns (NullifierType) {
        return nType;
    }

    function getVerificationMethod(bytes32[] calldata) external view returns (uint256) {
        return method;
    }
}

contract MockRoot is IZKPassportRootVerifier {
    bool public valid = true;
    bytes32 public uid = keccak256("uid");
    MockHelper public helper;

    constructor(MockHelper h) {
        helper = h;
    }

    function set(bool v, bytes32 u) external {
        (valid, uid) = (v, u);
    }

    function verify(ProofVerificationParams calldata) external view returns (bool, bytes32, IZKPassportHelper) {
        return (valid, uid, helper);
    }
}

contract ZKPassportIdentityVerifierTest is Test {
    MockHelper helper;
    MockRoot root;
    ZKPassportIdentityVerifier adapter;
    IdentityRegistry registry;
    address alice = makeAddr("alice");

    function setUp() public {
        helper = new MockHelper();
        root = new MockRoot(helper);
        adapter = new ZKPassportIdentityVerifier(root, "vault.example", "idlink-v1", 7 days, false);
        registry = new IdentityRegistry(adapter);
        helper.set(alice, block.chainid, true, NullifierType.SALTED_NULLIFIER, 101);
    }

    function _proof(string memory domain, string memory scope, bool devMode, uint256 validity)
        internal
        pure
        returns (bytes memory)
    {
        bytes32[] memory pub = new bytes32[](4);
        return abi.encode(
            ProofVerificationParams({
                version: bytes32(uint256(0x17) << 208),
                proofVerificationData: ProofVerificationData({
                    vkeyHash: bytes32(uint256(1)), proof: hex"beef", publicInputs: pub
                }),
                committedInputs: hex"01",
                serviceConfig: ServiceConfig({
                    validityPeriodInSeconds: validity, domain: domain, scope: scope, devMode: devMode
                })
            })
        );
    }

    function _good() internal pure returns (bytes memory) {
        return _proof("vault.example", "idlink-v1", false, 7 days);
    }

    function test_happyPath_linksThroughRegistry() public {
        vm.prank(alice);
        bytes32 n = registry.link(_good());
        assertEq(n, keccak256("uid"));
        assertEq(registry.nullifierOf(alice), n);
    }

    function test_rejectsDevMode() public {
        vm.expectRevert(ZKPassportIdentityVerifier.DevModeProof.selector);
        adapter.verify(alice, _proof("vault.example", "idlink-v1", true, 7 days));
    }

    function test_rejectsLongValidity() public {
        vm.expectRevert(abi.encodeWithSelector(ZKPassportIdentityVerifier.ValidityTooLong.selector, 30 days));
        adapter.verify(alice, _proof("vault.example", "idlink-v1", false, 30 days));
    }

    function test_rejectsForeignDomainOrScope() public {
        vm.expectRevert(ZKPassportIdentityVerifier.WrongService.selector);
        adapter.verify(alice, _proof("evil.example", "idlink-v1", false, 1 days));
        vm.expectRevert(ZKPassportIdentityVerifier.WrongService.selector);
        adapter.verify(alice, _proof("vault.example", "other", false, 1 days));
    }

    function test_rejectsInvalidProof() public {
        root.set(false, keccak256("uid"));
        vm.expectRevert(ZKPassportIdentityVerifier.ProofInvalid.selector);
        adapter.verify(alice, _good());
    }

    function test_rejectsZeroIdentifier() public {
        root.set(true, bytes32(0));
        vm.expectRevert(ZKPassportIdentityVerifier.ZeroIdentifier.selector);
        adapter.verify(alice, _good());
    }

    function test_rejectsHelperScopeMismatch() public {
        helper.set(alice, block.chainid, false, NullifierType.SALTED_NULLIFIER, 101);
        vm.expectRevert(ZKPassportIdentityVerifier.WrongService.selector);
        adapter.verify(alice, _good());
    }

    function test_rejectsNoneAndMockNullifiers() public {
        NullifierType[3] memory bad = [
            NullifierType.NONE_NULLIFIER, NullifierType.SALTED_MOCK_NULLIFIER, NullifierType.NON_SALTED_MOCK_NULLIFIER
        ];
        for (uint256 i; i < bad.length; ++i) {
            helper.set(alice, block.chainid, true, bad[i], 101);
            vm.expectRevert(abi.encodeWithSelector(ZKPassportIdentityVerifier.NullifierTypeNotAllowed.selector, bad[i]));
            adapter.verify(alice, _good());
        }
    }

    function test_nonSaltedOnlyWhenAllowed() public {
        helper.set(alice, block.chainid, true, NullifierType.NON_SALTED_NULLIFIER, 101);
        vm.expectRevert(
            abi.encodeWithSelector(
                ZKPassportIdentityVerifier.NullifierTypeNotAllowed.selector, NullifierType.NON_SALTED_NULLIFIER
            )
        );
        adapter.verify(alice, _good());

        ZKPassportIdentityVerifier permissive =
            new ZKPassportIdentityVerifier(root, "vault.example", "idlink-v1", 7 days, true);
        assertEq(permissive.verify(alice, _good()), keccak256("uid"));
    }

    function test_rejectsCameraOnlyCredentials() public {
        helper.set(alice, block.chainid, true, NullifierType.SALTED_NULLIFIER, 200);
        vm.expectRevert(abi.encodeWithSelector(ZKPassportIdentityVerifier.NotChipSigned.selector, 200));
        adapter.verify(alice, _good());
    }

    function test_rejectsProofBoundToOtherAccountOrChain() public {
        address mallory = makeAddr("mallory");
        vm.expectRevert(abi.encodeWithSelector(ZKPassportIdentityVerifier.WrongBinding.selector, alice, block.chainid));
        adapter.verify(mallory, _good());

        helper.set(alice, 1, true, NullifierType.SALTED_NULLIFIER, 101);
        vm.expectRevert(abi.encodeWithSelector(ZKPassportIdentityVerifier.WrongBinding.selector, alice, 1));
        adapter.verify(alice, _good());
    }
}
