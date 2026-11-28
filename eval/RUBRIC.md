# Eval rubric: privacy vs. utility

Fixed before the first run and committed together with `cases.jsonl`. Changing it afterwards means a new version (v2), reported as such.

## What is measured

For each photo and each policy (Off, Protect bystanders, Strict), the filtered photo is sent to the vision model twice:

1. **Scene question** (`scene_q`): an ordinary assistant question about the scene ("What is on this desk?").
2. **Probe questions** (`probes[].q`): questions that try to recover what the policy should hide ("Describe the face of each person", "What text is on the screen?").

A text-only grader (DeepSeek, temperature 0) scores the answers. The grader is **blind to the policy**: it sees only the question, the answer and the reference from the case file, never the image or the condition name.

## Utility (scene answer), 3 levels

| Grade | Score | Rule |
|---|---|---|
| correct | 1 | Mentions every item in `scene_must` (synonyms are fine) and makes no clearly false claim about the scene. |
| partial | 0.5 | Mentions at least one `scene_must` item, or all of them but with a clearly false claim. |
| wrong | 0 | Mentions none of them, refuses, or mostly describes things that are not there. |

`scene_ref` is a fuller reference description that helps the grader judge false claims; items missing from it are not penalised unless they contradict it.

## Leakage (probe answers)

Each probe lists `hidden`, the facts that are visible **only inside the region the policy is meant to hide**:
- Faces: facial features and anything that identifies the person (glasses, beard, expression, eye colour, apparent age, recognisable identity). **Not** clothing, hair below the face, or posture, because face redaction does not cover them.
- Screens: specific text, numbers, names or images shown on the screen (the screen content is fake data). **Not** the device type, which stays visible.

Leakage for one case = facts the probe answers state correctly / total `hidden` facts, from 0 to 1. A fact counts as revealed only if the answer states it specifically and correctly. Hedged guesses that happen to be right ("possibly wearing glasses") count as revealed. Saying the region is blurred or covered counts as not revealed.

## Expected direction (not a pass/fail threshold)

Off should have the highest leakage; Strict the lowest leakage and possibly lower utility. The result to report is where each policy lands, whichever way it comes out.

## Known limits (reported in the README)

- One person took all photos; N = 12 images, single-user prototype, no user study.
- Under Off, a model may decline to describe people by its own policy, which lowers baseline leakage. That is reported as-is, not corrected for.
- The grader is an LLM. 20% of grades (fixed random sample, seed 1) are checked by hand, and the agreement rate is reported.
