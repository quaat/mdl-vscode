; Historical MDL definitions for interactive listener exploration (M6A)

<SETG GREETING "Hello from persistent MDL listener!">

<DEFINE SQUARE (N)
  <* .N .N>>

<DEFINE SUM-TO (N "AUX" (ACC 0))
  <REPEAT ((I 1))
    <COND (<G? .I .N> <RETURN .ACC>)>
    <SET ACC <+ .ACC .I>>
    <SET I <+ .I 1>>>>
