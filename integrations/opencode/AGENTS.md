# OpenCode plugin

- Keep `Plugin.define().setup` focused on registration and lifecycle. Extract named, module-local helpers for preset resolution and request-body changes when they make the flow easier to read.
- Treat config and HTTP JSON as `unknown` until validated. Keep preset precedence and `null` semantics explicit; avoid generic deep merges.
- Apply auxiliary presets after the selected variant. Preserve unrelated request fields and leave primary requests unchanged.
- Keep provider transforms synchronous and repeatable. Serialize refreshes, retry failed inventory publication, and cancel timers and subscriptions on unload.
- Test behavior through the plugin entry point. When changing refresh logic, make the test double rebuild inventory on reload and cover failure recovery.
- Run `npm run check` and `npm test` from this directory.
