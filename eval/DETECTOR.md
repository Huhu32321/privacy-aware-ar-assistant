# Face model choice (decided on a separate dev set, before any LLM call)

The first pass with MediaPipe's short-range BlazeFace missed 4 of 16 visible faces in the eval photos, mostly people standing a few metres away, which is the normal case for a headset view. To avoid tuning on the eval photos, the two available face models were compared on a **dev set**: the 20 other COCO candidates that passed the same selection filter but are not eval photos.

Ground truth: a COCO person annotation whose nose and at least one eye are marked visible counts as one visible face (30 faces in 20 images).

| Face model | Visible faces found | Extra detections |
|---|---|---|
| `blaze_face_short_range` | 11 / 30 (37%) | 0 |
| `blaze_face_full_range` | **21 / 30 (70%)** | 0 |

Counts are compared per image (not by box overlap), so this is an approximation.
Decision: full-range is the default everywhere (`?face=short` switches back). Speed on the dev laptop stays at 43–51 fps with face and object detection on every frame (GPU, 640×360).

On the 12 eval photos the full-range model finds 14 of 16 visible faces. The two misses (a face in deep shadow; a man in profile in a dim room) are left as they are: the leakage metric measures what such misses cost.

Face redaction margin was also widened (box padding 25% → 40%, more above and below) after seeing chin and cheek edges outside the pixelated area. That is a general property of BlazeFace boxes (eyebrows to mouth), not tuned per image.
