// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {MockIdentityVerifier} from "../src/dev/MockIdentityVerifier.sol";
import {IIdentityVerifier} from "../src/interfaces/IIdentityVerifier.sol";

contract IdentityRegistryTest is Test {
    IdentityRegistry reg;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    bytes32 constant N1 = keccak256("passport-2019");
    bytes32 constant N2 = keccak256("passport-2029");

    function setUp() public {
        reg = new IdentityRegistry(new MockIdentityVerifier());
    }

    function _link(address who, bytes32 n) internal {
        vm.prank(who);
        reg.link(abi.encode(who, n));
    }

    function test_constructor_rejectsZeroVerifier() public {
        vm.expectRevert(IdentityRegistry.ZeroVerifier.selector);
        new IdentityRegistry(IIdentityVerifier(address(0)));
    }

    function test_link_setsBothDirections() public {
        vm.warp(1234);
        _link(alice, N1);
        assertEq(reg.nullifierOf(alice), N1);
        assertEq(reg.accountOf(N1), alice);
        assertEq(reg.verifiedAt(alice), 1234);
    }

    function test_link_rejectsProofBoundToAnotherAccount() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MockIdentityVerifier.WrongAccount.selector, bob, alice));
        reg.link(abi.encode(alice, N1)); // bob replays a proof bound to alice
    }

    function test_link_rejectsZeroNullifier() public {
        vm.prank(alice);
        vm.expectRevert(IdentityRegistry.InvalidNullifier.selector);
        reg.link(abi.encode(alice, bytes32(0)));
    }

    function test_link_oneNullifierOneAccount() public {
        _link(alice, N1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.NullifierLinkedElsewhere.selector, alice));
        reg.link(abi.encode(bob, N1));
    }

    function test_link_isIdempotentForSameAccount() public {
        _link(alice, N1);
        _link(alice, N1);
        assertEq(reg.nullifierOf(alice), N1);
    }

    /// Renewed passport -> new nullifier. The old one stays reserved for alice.
    function test_relink_withRenewedDocument() public {
        _link(alice, N1);
        _link(alice, N2);
        assertEq(reg.nullifierOf(alice), N2);
        assertEq(reg.accountOf(N1), alice);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.NullifierLinkedElsewhere.selector, alice));
        reg.link(abi.encode(bob, N1));
    }

    function test_unlink_releasesNullifier() public {
        _link(alice, N1);
        vm.prank(alice);
        reg.unlink();
        assertEq(reg.nullifierOf(alice), bytes32(0));
        assertEq(reg.accountOf(N1), address(0));
        assertEq(reg.verifiedAt(alice), 0);
        _link(bob, N1); // now free
        assertEq(reg.accountOf(N1), bob);
    }

    function test_unlink_revertsWhenNotLinked() public {
        vm.prank(alice);
        vm.expectRevert(IdentityRegistry.NotLinked.selector);
        reg.unlink();
    }
}
