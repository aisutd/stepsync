# Previous experimental timing from kinematic substeps

This describes the earlier prototype, which is no longer called by the scorer.
The active implementation is [post-DTW anchor timing](anchor-timing.md).

The scorer uses extractor-provided `hip_relative_x_norm` and
`hip_relative_y_norm` with the CSV's original timestamps. It does not reconstruct
coordinates from image positions, generate features with Gemini, or measure
timing from the number of DTW repetitions.

`substep_timing.detect_boundaries` runs on dense reliable frames within the
selected tutorial step and on the practice recording. Mean joint speed provides
a skeletal quantity-of-motion (QoM) signal. Time-window median smoothing,
relative speed thresholds and hysteresis detect sustained pauses. A candidate
pause must also remain spatially stable; a slow turnaround is not a hold.
Smoothing, pause duration and boundary separation mostly scale with observed
step duration to reduce sensitivity to uniform pace changes. Prominent
speed minima and substantial changes in the multidimensional pose trajectory
also provide boundaries when movement remains continuous. Nearby candidates
are suppressed; a spatial excursion requirement rejects tiny turns. Start/end
are the observed motion envelope, not the first/last selected scoring keyframe.

An ordered sequence alignment matches independently detected boundary poses,
with compatible boundary types, bounded pose distance and a broad normalized
progress constraint. Missing/extra boundaries may be skipped. Only pairs that
are adjacent in BOTH boundary sequences form measured substeps. No practice
timestamp is synthesized by scaling the tutorial timeline. A tracking gap over
0.30 seconds inside the movement invalidates timing. At least 60% matched
temporal coverage in both movement envelopes is required.

For each matched substep, `ratio = practice_duration / reference_duration`.
Above one means slower; below one means faster. Scores use the duration-weighted
mean of `abs(log(ratio))`, converted using `100 * exp(-error)`. Thus fast and slow
parts cannot cancel. Recording lead-in cancels when interval durations are
subtracted. `timing.substeps` exposes original timestamps, durations, signed
differences, ratios, and hold/movement type for inspection. `tempoRatio` is the
median measured substep ratio. Per-section timing uses overlapping measured
substeps; it is an interval measurement, not frame-level timing.

All thresholds, the score curve, and the 80/20 overall weighting are provisional
product policy, NOT validated accuracy percentages. When timing is unavailable,
`timingScore` is null and the unmeasured 20-point contribution is withheld, so a
recording cannot master a step (>80) without a timing assessment. Movement error
still uses the existing DTW comparison and global mirror selection.

## Sources and alternatives

- Camurri et al., *The Dancer in the Eye*:
  https://radoslawniewiadomski.github.io/papers/MOCO16_camurrietal.pdf
  describes motion-energy threshold segmentation. Our skeletal mean-speed
  signal is an adaptation, not their silhouette QoM implementation.
- Noceti et al., *Human Motion Understanding for Selecting Action Timing*:
  https://www.frontiersin.org/journals/robotics-and-ai/articles/10.3389/frobt.2019.00058/full
  studies velocity minima and stop/start/change events. Our detector is inspired
  by these principles; it is not a reproduction or a validated dance recognizer.
- Shen and Hirayama, *Beat-aligned motor synergies and kinematic beat detection*:
  https://doi.org/10.1186/s12984-025-01626-8
  studies dance kinematic beats. A beat is not necessarily a substep boundary.
- PELT: https://centre-borelli.github.io/ruptures-docs/user-guide/detection/pelt/
  is an alternative for statistical change detection. It requires a suitable
  cost model and penalty and does not establish choreographic meaning itself.

## Limits and validation

Detected substeps are kinematic phases, not named or instructor-approved dance
parts. Hip-relative XY omits whole-body translation and depth-only movement.
Different viewpoints, repeated similar poses, tracking jitter and continuous
curved paths can create missed or ambiguous boundaries. Missing boundaries
reduce coverage; unavailable timing should not be interpreted as poor rhythm.
Short holds or very fast/small movements may be below the provisional thresholds.

Controlled tests cover turns, holds, uniform pace changes, local pace changes,
sampling rate, clock offsets and tracking loss. Real CSV self-comparisons are
useful smoke checks, but human-annotated tutorial/student pairs are still needed
to evaluate boundary timestamp error, matching precision/recall, coverage and
agreement with instructor timing judgments. No claim of best-performing method
can be made before this comparison.
