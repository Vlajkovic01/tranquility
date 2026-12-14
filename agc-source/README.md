# Original AGC source code

These folders hold the Apollo 11 flight software for the Apollo Guidance
Computer, exactly as published in
[chrislgarry/Apollo-11](https://github.com/chrislgarry/Apollo-11):

- `Luminary099/` – the Lunar Module program (LMY99, revision 001, July 1969).
- `Comanche055/` – the Command Module program (CM055, revision 055, April 1969).

The code was written at the MIT Instrumentation Laboratory for NASA. It was
transcribed from printed listings held at the MIT Museum by the
[Virtual AGC project](https://www.ibiblio.org/apollo/) and its volunteers.
As a work of the United States government it is in the **public domain**.
Each folder keeps its original `README.md` with the transcription notes.

## Local changes

Only one change was made, so that the files assemble as published:

- `Luminary099/MAIN.agc`: two `$` include lines named files that are spelled
  differently in the repository (`LAMBERT_AIMPOINT_GUIDANCE.agc` →
  `GENERAL_LAMBERT_AIMPOINT_GUIDANCE.agc`, `TRIM_GIMBAL_CNTROL_SYSTEM.agc` →
  `TRIM_GIMBAL_CONTROL_SYSTEM.agc`).

With that change, Tranquility's assembler reproduces the Luminary099 core rope
word for word (see `test/assembler.test.ts`). The Comanche055 copy still
differs from the flown rope in a few words, which will be resolved in phase 3.
