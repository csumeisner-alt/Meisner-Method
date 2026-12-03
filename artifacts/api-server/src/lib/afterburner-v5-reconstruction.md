# AFTERBURNER 1 historical reconstruction

## Official signal rules

The strategy rules are unchanged: use completed daily VOO closes, calculate the trailing 100-session SMA100, and confirm a transition only after two consecutive XNYS sessions strictly on the same side of the SMA. Above means 100% SPXL; below means 100% VOO. Equality clears confirmation. A signal is recorded only when the target differs from the current position and is recommended for the next XNYS session open.

## Historical starting convention

The original V5 backtest's initial holding convention is not documented in the repository or supplied strategy specification. Do not claim that the original backtest started in SPXL, VOO, or any other asset.

For AFTERBURNER 1 reconstruction and audit, use this explicit convention:

1. Use the available validated VOO daily history to calculate SMA100.
2. Replay completed closes chronologically from the first available history, after the SMA warm-up.
3. The first two consecutive closes strictly above SMA100 silently establish a 100% SPXL baseline.
4. The first two consecutive closes strictly below SMA100 silently establish a 100% VOO baseline.
5. That first confirmed regime is initialization, not a BUY/SELL signal; it does not generate a notification.
6. Record only later confirmed transitions between the two positions.

This convention is an approved reconstruction rule only, not a verified description of the original V5 backtest.

## Audit period

The official reference period is inclusive: April 18, 2013 through December 1, 2026. Earlier available closes provide SMA warm-up and establish the period-start position; pre-period transitions are not included in the official-period signal CSV.

## Independent verification and data quality

`afterburner_reference.py` is a separate Python Decimal implementation. It replays the same validated daily-close sequence and independently checks XNYS session continuity and each transition's next-session open. The audit compares every transition and the resulting position against the production TypeScript engine before writing CSV output.

The live history fetch fails closed on missing or duplicate sessions, invalid closes, unfinished latest sessions, stale Yahoo HTTP response metadata, a missing latest-session cross-check, or a disagreement between the max-range history and a fresh short-range daily-chart response. Yahoo does not provide a per-candle last-modified timestamp or guarantee that its origin data was refreshed before a recent response was served; the second request and HTTP cache metadata reduce but cannot eliminate that provider-origin limitation.
