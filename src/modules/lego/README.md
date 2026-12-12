# EncoreCut LEGO modules

Optional features live in `src/modules/<id>/` with a `lego.json` manifest. They snap onto the core
through a tiny, marked contract, so they survive `git pull` of a newer core that never heard of them.

## Contract

The installer touches the core in exactly these places — every injected line ends with `@lego`,
every generated file starts with `// @lego:<id>`:

| Core file | Injected |
|---|---|
| `src/components/SolarSystemNav.tsx` | import + `mountSolarPlugins(...)` after the sun, `update()` per frame, `handleTap()` on canvas taps, `dispose()` |
| `src/app/layout.tsx` | import + `<LegoGlobalUi />` after `{children}` |
| `src/app/**` | each module's `app/` folder mirrored (routes / pages) |
| `.env.example` | the module's `env` block between `# >>> @lego:<id>` markers |

Modules talk to the scene only through `SolarPlugin` (`solar-host.ts`) and read UI state from the
scene's `data-solar-planet` / `data-solar-moon` attributes — no imports of core React state.

## Re-attach after pulling a newer core

```
git pull
node src/modules/lego/install.mjs
```

If the module folder isn't in the newer version, bring it back first, e.g.
`git checkout <branch-or-commit-with-module> -- src/modules`, then run the installer.

If a core file changed so much that an anchor can't be found, the installer stops and names it;
add a new anchor regex in `install.mjs` (`CORE_PATCHES`). Nothing is half-written.

## Remove

```
node src/modules/lego/install.mjs --uninstall
```
