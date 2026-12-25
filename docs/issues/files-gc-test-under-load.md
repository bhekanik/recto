# A file cleanup test fails when the machine is busy

Status: open.

`convex/files.gc.test.ts`, "account deletion finishes an already-hidden document cleanup job", fails now and then when other heavy jobs run on the same machine. It also failed on an unchanged checkout of `b7fccdf`, so it predates the 2026-12-25 interface work. It passes when run alone.

The cause is not established. Close this when the test passes in ten runs under load, or when the timing it depends on is removed.
