// Rules shared by every backend and the UI. Plain values, no storage.

// A student out of class this long is treated as not coming back: they leave
// the "out" list and their seat returns to normal, but the visit stays in their
// history as "did not return". Derived from the timestamp when read, never
// written — so no job has to run, and no viewer's screen has to be open at the
// sixty-minute mark for it to happen.
export const NO_RETURN_AFTER_MIN = 60;
