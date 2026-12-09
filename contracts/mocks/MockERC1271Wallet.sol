// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

// minimal contract wallet (ERC-1271) used to test check-in with a smart-contract holder
contract MockERC1271Wallet is IERC721Receiver {
    bytes4 private constant MAGIC = 0x1626ba7e;

    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && recovered == signer ? MAGIC : bytes4(0xffffffff);
    }

    function buy(address ticket, uint256 eventId) external payable {
        (bool ok,) = ticket.call{value: msg.value}(abi.encodeWithSignature("buyTicket(uint256)", eventId));
        require(ok, "buy failed");
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}
