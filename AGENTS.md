## Release version

After changing server code, remind the developer to manually update the
`RELEASE_VERSION` constant in [src/server.ts](src/server.ts) before building and
deploying a release. The `get_release_version` MCP tool reports that value from
the running build.
