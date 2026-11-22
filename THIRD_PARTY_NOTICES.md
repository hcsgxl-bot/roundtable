# Third-party notices

Agent Chatroom is licensed under Apache-2.0. Third-party packages retain their own licenses; this project's LICENSE does not relicense them.

| Direct runtime package | License |
| ---------------------- | ------- |
| @fastify/cookie        | MIT     |
| @fastify/static        | MIT     |
| fastify                | MIT     |
| markdown-to-jsx        | MIT     |
| qrcode-generator       | MIT     |
| react                  | MIT     |
| react-dom              | MIT     |

The complete installed dependency graph, including transitive and build-time packages, is fixed by `package-lock.json`. Its currently declared licenses are MIT, ISC, BSD-3-Clause, Apache-2.0 and BlueOak-1.0.0. `npm run licenses:check` rejects unreviewed license identifiers; metadata checks do not replace a review of the actual license text when adding or copying code.

The source release excludes `node_modules`. Package installation retains each package's upstream license files. Frontend bundles include React, React DOM, Scheduler, qrcode-generator and [markdown-to-jsx](https://github.com/quantizor/markdown-to-jsx). Their full notices are generated in [third_party/frontend-LICENSES.txt](third_party/frontend-LICENSES.txt) and emitted as `dist/THIRD_PARTY_LICENSES.txt`. The build also emits this project's LICENSE and NOTICE. A newly bundled package requires an explicit notice review before the build succeeds.

qrcode-generator 2.0.4 declares MIT in its package metadata and source header, but the installed npm package does not contain a standalone LICENSE file. Its [upstream license](https://github.com/kazuhikoarase/qrcode-generator/blob/master/LICENSE), matching the source's 2009 Kazuhiko Arase attribution, is retained in [third_party/qrcode-generator.LICENSE](third_party/qrcode-generator.LICENSE).

OpenAgents and OpenMausBot were research references, not copied product-source dependencies. Provenance and future reuse requirements are described in [docs/OPEN_SOURCE.md](docs/OPEN_SOURCE.md). Any future extraction must add the original path, version, applicable license and changes; do not remove existing copyright or attribution notices.
