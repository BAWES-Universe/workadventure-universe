# Local two-process queue test

The script is disposable test infrastructure. It uses two real worker processes, the Orbit checkout's own Prisma client and queue module, the version preview migration and a temporary PostgreSQL 16.16 database on Linux x64. No renderer or application server runs. The database binds to an ephemeral loopback port, uses a temporary password, and shuts down and removes the database directory when the run finishes. Run as a non-root user.

From the folder containing queue.cjs, with ORBIT pointing to the prepared Orbit checkout including its generated Prisma client, use the following commands.

~~~sh
npm install --prefix . --ignore-scripts --no-audit --no-fund @embedded-postgres/linux-x64@16.16.0-beta.19 pg@8.23.1
node node_modules/@embedded-postgres/linux-x64/scripts/hydrate-symlinks.js
runner="$PWD/queue.cjs"
cd "$ORBIT"
node "$runner"
~~~

The temporary database starts with minimal artifact, library and retirement tables. The script applies the real version preview migration, then forks independent Node workers loading Orbit's queue functions. It terminates one worker after it claims a job and starts a replacement. The test moves the old lease's timestamp into the past to keep the run short. A deletion test removes a saved version after a claim and before completion. The expected result is two retired keys and no remaining queue entry for the deleted version. No actual file upload or capture is involved.

For the additional outage and recovery check, run the same command with CHECK_RETRY=1 in the environment. This starts a loopback-only HTTP fixture in the temporary test process. Its first screenshot request returns 503. One worker records the job as waiting, a second worker reclaims it after the normal delay and receives two synthetic two-color raster images. The test uses the actual Orbit renderStill function to encode a card and a link and checks that the job then reaches done. Storage is simulated. The test does not start a browser or any deployed service.
