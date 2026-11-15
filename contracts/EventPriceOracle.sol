// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";

// ui only, no contract logic depends on it
contract EventPriceOracle {
    AggregatorV3Interface public immutable feed;

    error ZeroAddress();
    error InvalidPrice();

    constructor(address feedAddress) {
        if (feedAddress == address(0)) revert ZeroAddress();
        feed = AggregatorV3Interface(feedAddress);
    }

    function latestEthUsd() external view returns (int256 answer, uint8 feedDecimals, uint256 updatedAt) {
        (, answer,, updatedAt,) = feed.latestRoundData();
        if (answer <= 0) revert InvalidPrice();
        feedDecimals = feed.decimals();
    }
}