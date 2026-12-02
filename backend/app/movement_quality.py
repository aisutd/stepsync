import math
ACTIVE_DISTANCE=0.25
LIMBS=(13,14,15,16,25,26,27,28)
CHAINS=((11,13,15),(12,14,16),(23,25,27),(24,26,28))
def display_score(quality: float) -> int:
    return round(100.0*min(1.0,max(0.0,quality))) if math.isfinite(quality) else 0
def assess(ref_frames,usr_frames,dtw_cost: float,*,timing_trace=None):
    from .dtw_compare import _score_movement_dtw_travel
    return _score_movement_dtw_travel(ref_frames,usr_frames,dtw_cost)
