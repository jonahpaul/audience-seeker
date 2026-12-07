// The four environment-variable names a keyed source may name, and the only ones the live
// Credentials layer reads (docs/decisions/0015, "Added after the review", "Only four names").
// The same four are the only secrets the collect step of collect.yml may hold (0015, part B).
// Defined once here so that the unit test of the layer and the workflow rule test pin one set.
export const SOURCE_KEY_NAMES = [
  'SOURCE_KEY_1',
  'SOURCE_KEY_2',
  'SOURCE_KEY_3',
  'SOURCE_KEY_4',
] as const;
