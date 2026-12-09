;"Scratch forms for evaluating in the persistent MDL listener.
  In MDL, ';' comments out the next object, so this note is one string.
  1. Load defs.mud into the listener
     (VS Code: MDL: Load File into Listener; Emacs: C-c C-l in defs.mud).
  2. Place the cursor inside a form and evaluate it
     (VS Code: MDL: Evaluate Current Form; Emacs: C-M-x)."

,GREETING

<SQUARE 7>

<SUM-TO 10>

<SETG COUNTER 1>

<SETG COUNTER <+ ,COUNTER 1>>
