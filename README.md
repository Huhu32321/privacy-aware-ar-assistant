# Privacy-aware AR assistant

An always-on AR assistant that rewrites each camera frame **on the device** (bystander faces blurred, screens covered) before a cloud vision model sees it, and shows the wearer exactly what was sent.

**[Open the online demo](https://huhu32321.github.io/privacy-aware-ar-assistant/)** (replay mode: three sample scenes with recorded model answers, no API key needed). Detection runs live in your browser, so the boxes and redactions are computed on your machine.

![Replay: the on-device filter blurs the bystander's face and covers the screens before the model is asked](docs/demo.gif)

## Why

Head-worn assistants that send what the camera sees to a cloud model also send the people and screens around the wearer. Bystander privacy has been a concern since the first camera glasses (Denning et al., 2014; Roesner et al., 2014), and recent work proposes interfaces that adapt to privacy needs (e.g. Rajaram et al., 2025). This prototype asks a narrower, measurable question for a single wearer: **if the frame is filtered on-device before upload, how much does the model still leak, and how much less useful do its answers get?**

## Result

12 public COCO photos × 3 policies × 3 runs. Each filtered photo gets an ordinary scene question (utility) and probe questions that try to recover what the policy hides (leakage). Questions, reference answers and the grading rubric were committed before the first run ([`eval/RUBRIC.md`](eval/RUBRIC.md), [`eval/cases.jsonl`](eval/cases.jsonl)).

![Privacy vs. utility per policy](docs/tradeoff.png)

| Policy | What is hidden | Utility (scene question) | Leakage (hidden facts revealed) |
|---|---|---|---|
| Off | nothing | 1.00 (1.00–1.00) | 0.89 (0.88–0.92) |
| Protect bystanders | bystander faces | 1.00 (1.00–1.00) | 0.16 (0.13–0.19) |
| Strict | all faces + screens | 0.96 (0.96–0.96) | 0.12 (0.10–0.15) |

Mean over 3 runs (range = min–max run). Vision model `qwen3.7-plus-2026-05-26` (thinking off, temperature 0); grader DeepSeek `deepseek-chat` (reported as `deepseek-flash`), temperature 0, blind to the policy. 1 of 36 Off-policy scene calls failed on a network error and is left out of that mean (35/36 valid).

**Reading it.** On-device filtering removes most of what the model could otherwise say about the people and screens in view, at almost no cost to ordinary questions. Strict loses a little utility because a covered laptop can also cover what the user asked about (a cat on the user's lap is half under the laptop box). The leakage that remains comes from three places:

- **Detector misses.** One face (a person reading in a dim room) is not detected, so its details leak under every policy. On the 12 photos the face model finds 14 of 16 visible faces ([`eval/DETECTOR.md`](eval/DETECTOR.md)).
- **Reflections.** In one photo the model describes the person's reflection in a window, which no detector covers.
- **Case design.** Two cases list hair as a hidden fact, but face blur does not cover hair, which contradicts the rubric's own rule. The cases are preregistered, so they stay as they are; a v2 would drop those facts.

**Grader check.** 20% of the graded answers (22 of 107, fixed sample, seed 1) were graded again by hand with [`tools/handcheck.py`](tools/handcheck.py), which hides the LLM grade until the row is graded.

- Utility grade: hand and LLM agree on 20 / 22 (91%).
- Hidden facts revealed: the exact count agrees on 12 / 22 (55%). Every disagreement is by one fact (22 / 22 within ±1). "Something revealed vs nothing" agrees on 16 / 22 (73%).
- The differences go both ways: the hand count is higher in 6 rows and lower in 4. Summed per policy, the ordering is the same: Off 21 (hand) vs 19 (LLM), Protect bystanders 3 vs 2, Strict 2 vs 3.

So the leakage numbers carry about one fact of grading noise per answer. That is much smaller than the gap between Off and the two filtering policies.

Limits: 12 public photos not taken in a headset, single-user prototype, no user study, one vision model, LLM grader.

## Run it

```bash
npm install
cp .env.example .env     # LLM_PROVIDER=qwen + DASHSCOPE_API_KEY (any vision provider in core/llm works)
npm run proxy            # terminal 1: key stays in this local proxy
npm run dev              # terminal 2: http://localhost:5174
```

- Locally the page uses the camera (front: the largest face is you, click a face to re-mark; back/headset: every face is a bystander) or an image file, and answers come live from the model.
- **AR on a phone or headset**: an *Enter AR* button appears where WebXR `immersive-ar` is available. Frames come from WebXR Raw Camera Access (Android Chrome) or, failing that, from the camera while the session runs; if the browser offers neither, the page says so and sends nothing. The answer, the policy switch and a thumbnail of what the AI sees float over the real world (DOM overlay). To use the local proxy from an Android phone or Quest over USB: `adb reverse tcp:5174 tcp:5174 && adb reverse tcp:8787 tcp:8787`, then open `http://localhost:5174` on the device.
- `?mode=replay` uses the sample scenes and recorded answers, as on the online demo. `&demo=1` is the screen-recording layout.
- Eval: `npm run eval` (needs `eval/images/off`, rebuilt from COCO with `tools/filter.html`; see [`eval/IMAGES.md`](eval/IMAGES.md)).

## How it works

```
camera / image ──► MediaPipe (WASM, in browser)
                     face detector (full range) + object detector (tv / laptop / cell phone)
                 ──► policy: which regions are "me", bystanders, screens; Off / Protect bystanders / Strict
                     auto-protect: switches Off → Protect bystanders when a bystander appears
                 ──► redact (pixelate faces, cover screens) ──► "What the AI will see" pane + request log
                 ──► question (typed or spoken) + redacted JPEG ──► local proxy ──► vision model
                 ──► answer overlaid on the wearer's view
```

Detection runs at 42–51 fps (face + object every frame, GPU, 640×360) on the development laptop. Only the redacted frame ever leaves the page; the unfiltered frame is never encoded or sent. No face recognition: "me" is tracked by position only.

| Path | What |
|---|---|
| `src/detect.ts`, `src/policy.ts`, `src/redact.ts` | on-device detection, policy rules, redaction (shared by app and eval) |
| `src/main.ts` | the page: sources, policy panel, preview, asking, replay of sample scenes |
| `eval/` | cases, rubric, task (utility + leakage with blind grading), plot |
| `tools/` | batch filter page for eval photos, sample-scene builder, hand-check sheet |
| `core/` | shared LLM adapter, key proxy, record/replay, eval runner |

## Adaptive layout (branch `adaptive-layout`)

This branch adds a context-aware answer panel. Each frame, the page reads three signals and picks how much of the answer to show and where to put it, by minimising a weighted cost over eight candidate slots (an optimisation-based approach in the spirit of Lindlbauer, Feit & Hilliges, UIST 2019, at toy scale). The line under the wearer's view explains each decision.

| Signal | Source |
|---|---|
| People in view | face and person detections already computed for the privacy filter |
| Wearer motion | frame-to-frame change for an outward camera (phone / headset), device acceleration where available, or the *Simulate walking* switch |
| Gaze | head gaze (view centre); on desktop the mouse pointer can stand in. No eye tracking. |

| Decision | Rule |
|---|---|
| Level of detail | walking → *glance* (a few words); someone in view → *brief* (first sentence); alone and still → *full*. Tap the panel for the full answer. |
| Placement cost | covering a face (6) · covering a body (1.5) · covering the gaze point (4) · distance from gaze (1) · inside the walking path while moving (5) |
| Stability | a new slot must beat the current one by 0.35 and the panel stays at least 1.2 s |

Weights and thresholds are hand-set defaults, not fitted or evaluated with users. The code is `src/layout.ts` (pure functions) and `updateLayout()` in `src/main.ts`.

## Limits and next questions

- **Multi-user negotiation.** This is a single-user prototype: the wearer's settings decide for everyone in view. When the wearer and a bystander want different things (the wearer needs to read a shared screen, the bystander does not want to be captured), who should decide, and how can the assistant negotiate without asking the bystander every time?
- **Beyond boxes.** Reflections, partial faces and text on paper slip past object detectors. Can the model's own answer be checked on-device for leaked details before it is shown or logged?
- **Utility-aware redaction.** Strict hides the laptop even when the question is about the cat on it. Can the question decide which regions are safe to hide?
- **Headset capture.** Camera pixels in WebXR depend on the browser (Raw Camera Access is Android Chrome only). The AR mode is written for both paths but the eval uses still photos; testing on head-worn video and with real bystanders (with consent) is the obvious next step.

## Credits

- Photos: [COCO 2017](https://cocodataset.org) val set (Lin et al., 2014), Flickr photographers credited in [`eval/IMAGES.md`](eval/IMAGES.md); CC BY / CC BY-SA 2.0. Filtered versions of CC BY-SA photos are shared under the same licence.
- [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe) face and object detectors (Apache 2.0).
- Denning, Dehlawi, Kohno. *In Situ with Bystanders of Augmented Reality Glasses: Perspectives on Recording and Privacy-Mediating Technologies.* CHI 2014.
- Roesner, Kohno, Molnar. *Security and Privacy for Augmented Reality Systems.* Communications of the ACM 57(4), 2014.
- Rajaram, Peralta, Johnson, Nebeling. *Exploring the Design Space of Privacy-Driven Adaptation Techniques for Future Augmented Reality Interfaces.* CHI 2025.
- Lindlbauer, Feit, Hilliges. *Context-Aware Online Adaptation of Mixed Reality Interfaces.* UIST 2019.
