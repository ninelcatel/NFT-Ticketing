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

    // EIP-712 struct type, the wallet shows these fields when the holder signs
    bytes32 internal constant CHECKIN_TYPEHASH =
        keccak256("CheckIn(uint256 eventId,uint256 ticketId,address holder,uint256 nonce,uint256 deadline)");

    // struct hash for the typed data, the domain (chain id + contract) is added by EIP712
    function checkinStructHash(uint256 eventId, uint256 ticketId, address holder, uint256 nonce, uint256 deadline)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(CHECKIN_TYPEHASH, eventId, ticketId, holder, nonce, deadline));
    }
}
