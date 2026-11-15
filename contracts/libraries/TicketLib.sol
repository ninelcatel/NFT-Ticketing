// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

library TicketLib {
    uint256 internal constant BPS_DENOMINATOR = 10_000;

    // resale cap equals face value, keeps scalping out
    function computeResaleCap(uint256 faceValue) internal pure returns (uint256) {
        return faceValue;
    }

    // fee in basis points
    function computeFee(uint256 price, uint16 feeBps) internal pure returns (uint256) {
        return (price * feeBps) / BPS_DENOMINATOR;
    }

    // binds chain id and contract address so payloads dont replay elsewhere
    function checkinDigest(
        uint256 chainId,
        address ticketContract,
        uint256 ticketId,
        address holder,
        uint256 nonce,
        uint256 deadline
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(chainId, ticketContract, ticketId, holder, nonce, deadline));
    }
}