# Post-DTW timing anchors

The scorer reuses the chosen movement DTW path. It does not run a new temporal
alignment, independently match automatically detected substeps, change the
learner-selected step, or synthesize feature values. Reference clipping and
global mirror selection are unchanged. Direct/mirrored DTW comparisons still
choose the movement orientation; timing reuses only the selected path.

## Anchor evidence

DTW keyframe pairs propose a search corridor. Dense reference observations also
propose anchors inside that corridor, so a short step with three sparse scoring
keyframes is not restricted to those three timestamps. Candidate learner frames
are selected by pose and direction, never equal elapsed time. No second DTW is
run. Original dense CSV observations, when
available, refine the learner match within its contiguous plausible neighborhood
and inspect off-path frames on both timelines. Without dense observations the
same checks operate on the supplied keyframes, including their real sampling
gaps. Every nominal timestamp belongs to an actual extracted frame.

Coordinates come directly from `hip_relative_x_norm` / `hip_relative_y_norm`.
The CSV reader filters landmarks below its visibility/presence threshold. The
existing pose metric gates match quality. For near-best matching precision the
same metric is evaluated without its 7-degree / 0.10-torso-length dead bands:
those allowances are useful for movement scoring but otherwise produce
artificial zero-error plateaus. Movement scoring retains its original allowances.

Incoming and outgoing per-joint displacement directions are compared separately,
without dividing by speed. Tiny displacements are uncertain/stationary, not
direction evidence. Confident opposite directions fail even at identical poses.
Moving-joint direction support is displacement-weighted, with a configurable
70% agreement requirement. A small noisy ankle displacement cannot veto a
clearly corresponding large arm movement; dominant opposite motion still fails.
Two-sided context is required; neither endpoints nor one-to-one matches are
automatically trustworthy. Static hold interiors cannot anchor timing.

For each anchor, both timelines retain contiguous near-best pose/context matches.
Range edges extend to the midpoint toward the adjacent observation, clipped to
recording bounds. Excessive gaps or ambiguity reject the anchor. Alternative
similarly good occurrences inside the surrounding DTW corridor are checked on
BOTH timelines; unresolved alternatives reject the candidate. This is a local
ambiguity check, not a guarantee of globally unique choreography. An occurrence
outside ordered neighboring matches is treated as resolved by the existing
alignment. Repetitive/wrong alignments remain a limitation.

Overlapping candidate events prefer narrower ranges, then lower pose error.
Selected anchor times increase strictly on both timelines.

## Intervals and feedback

Starting at an accepted anchor A, search forward for the first B with positive,
separated duration ranges, sufficient elapsed time and bounded relative timing
uncertainty. Continue from B, so interval lengths follow evidence rather than a
fixed window. Also measure the outer reliable anchors.

For either timeline: `elapsed_range = [B.low-A.high, B.high-A.low]`.
For extra learner time:

```
nominal = learner_elapsed - reference_elapsed
low = learner_elapsed_low - reference_elapsed_high
high = learner_elapsed_high - reference_elapsed_low
```

Only `low > meaningful_difference` supports "longer". Only
`high < -meaningful_difference` supports "less time". Otherwise the directional
claim is unresolved. Original timestamps preserve tempo differences; subtracting
interval endpoints cancels recording-start offsets.

Pose equality and equal video times are NOT required. Similar poses at different
elapsed times are eligible; ambiguity limits describe uncertainty on each own
timeline, not a maximum allowed time offset between videos. The results view
also preserves DTW movement pairs instead of replacing them with equal-elapsed-
time frames. Its display-sample tolerance is only a lookup check on each own
video clock. Gemini receives those corresponding movement measurements.

At most one deterministic timing takeaway is returned. Consistent measured
interval ratios can support an overall takeaway. A local takeaway needs a
resolved interval whose ratio range is separate from the other measured ranges.
A single interval only supports a statement about that measured span. No
hesitation/pause claim is generated, because anchors alone do not establish one.
Gemini continues to receive measured pose corrections; it does not assign timing
anchors, timing scores, or timing conclusions.

`timing.anchors`, `timing.substeps`, `timing.overall`, and `timing.takeaway` return
nominal times plus plausible ranges for inspection / future UI highlights. These
are heuristic sampling/matching ranges, NOT statistical confidence intervals.
The practice result shows at most the single timing takeaway.

## Configurable defaults and scoring policy

`TimingConfig` in `app/anchor_timing.py` is accepted by
`measure_anchor_timing(..., config=...)`. Its values are included in the result.

| Setting | Default | Units / meaning |
|---|---:|---|
| max_pose_error | 0.12 | Existing dimensionless pose-distance scale |
| near_best_tolerance | 0.001 | Same scale without movement-score dead bands |
| context_seconds | 0.20 | Two-sided displacement context |
| movement_floor | 0.015 | Torso-length displacement; tiny direction is unknown |
| min_direction_cosine | 0.30 | Direction agreement, independent of speed |
| max_sampling_gap_seconds | 0.30 | Maximum observation gap |
| max_ambiguity_seconds | 0.35 | Maximum expanded range width on either timeline |
| min_direction_agreement | 0.70 | Displacement-weighted direction agreement |
| min_interval_seconds | 0.20 | Minimum nominal elapsed time; uncertainty checks still apply |
| max_relative_interval_uncertainty | 0.50 | Extra-time range width / reference duration |
| meaningful_difference_seconds | 0.10 | Minimum resolved directional difference |
| min_scored_coverage | 0.60 | Measured reference intervals / tutorial moving span |
| consistent_log_ratio_spread | 0.15 | Maximum log-ratio spread for overall pace takeaway |
| expand_dense_candidates | true | Search dense observations inside the existing DTW corridor |

The score is separate policy not specified by the proposal. Each interval's
duration-ratio range is formed from the duration bounds. Choose the ratio nearest
1 within that range; if it includes 1, no discrepancy is proven for that interval.
Convert its absolute log deviation using a duration-weighted mean and
`score = round(100*exp(-error))`. Local faster/slower errors do not cancel. A high
score means little resolved timing discrepancy, not proof of perfect rhythm.
Section scores use overlapping measured intervals and that same uncertainty-aware
error; the output does not claim finer timing within an interval.

No whole-step score is assigned without at least two reliable anchors, measurable
intervals and adequate moving-span coverage. A tracking gap inside the assessed
span invalidates timing. Partial-span feedback can remain available when coverage
is insufficient for scoring. The existing overall policy withholds the timing
contribution when timing is unavailable, preventing mastery (>80).

Coverage is assessed against the tutorial step. Preparation and recovery movements
in a longer learner recording do not dilute that coverage; the fraction of the
whole learner recording covered is returned separately as diagnostics. The UI
shows the actual reason for unavailable timing, including matched coverage when
applicable, instead of assuming that the dancer was not fully visible.

All thresholds and score mappings are provisional. Validate against human-marked
reference/student pairs, including repeated motions, idle padding, holds, noise,
viewpoint changes and varied speeds. Hip-relative XY cannot observe pure body
translation or depth-only motion. Sparse observations may correctly produce
insufficient evidence rather than a misleading exact timestamp.
