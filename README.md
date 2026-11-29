# Atelier 3D — Browser Styling & Cross-Designer Virtual Fit Studio

A local-first **Chromium Manifest V3 Extension** with a persistent **Side Panel** that captures clothing items, photos, and size guides from online stores and recreates them on an adjustable **3D parametric mannequin** so you can mix and match outfits across designers.

## Architecture Highlights
- **Persistent MV3 Side Panel**: Uses on-demand `chrome.scripting.executeScript` (zero static content scripts) and a two-step **Snap Size Guide** (`chrome.tabs.captureVisibleTab` + `allFrames: true` iframe/modal table capture).
- **SW-First Local Persistence**: Background Service Worker writes compressed WebP/JPEG blobs and draft garments directly to shared-origin `IndexedDB` (`atelier-3d-db`), tracking live job status in `chrome.storage.session`—avoiding MV3 binary IPC issues and surviving Side Panel reloads.
- **Provider-Agnostic Vision LLM (BYOK or Local)**: Direct REST adapters enforcing native structured schemas—Gemini (`x-goog-api-key`, `responseSchema`), OpenAI (`json_schema` strict mode), Anthropic (`tools` + forced `tool_choice`), and **Local OpenAI-compatible Vision LLMs** (`Ollama` / `LM Studio` with zero API key, automatic `json_schema` → `json_object` fallback, and XML-nonce prompt-injection fencing).
- **Stretch-, Rise- & Heel-Aware Fit Engine**: Supports negative-ease stretch fabrics (`ribbed_knit`, `jersey_stretch`, `stretch_denim`), rise-aware waistband interpolation, immutable `inseamCm` with heel floor-break diagnostics, deterministic missing-column imputation, and layering conflict detection.
- **Sculpted CC0 `.glb` Mannequins + Parametric 3D Engine**: Bundles anatomical CC0 MakeHuman v1.3.0 `.glb` mannequins (`feminine`, `masculine`, `neutral`) with live `BodyProfile` cm-slider deformation, surface-sampled enclosing `BodyLandmarks`, offline Three.js `RoomEnvironment` PMREM studio reflections (glossy lacquer / matte porcelain toggle), custom `.glb` mannequin import persisted in IndexedDB, Y-saddle trouser bifurcation, armscye sleeves, 4 cm bloused tucking, dual-shell (`-2.5 mm`) open-front lined outerwear, and a `GarmentMeshProvider` `.glb` plug-in interface.
- **Tiered Smart Texturing**: Procedural PBR fabric maps, high-pass luminance-equalized tileable swatches, Sobel-guarded torso-core flat-lay matting, and a reference-counted LRU GPU texture cache (`maxEntries = 12`).

## Quick Start

```bash
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome, Edge, Brave, or Arc.
2. Enable **Developer mode**, click **Load unpacked**, and select `dist/`.
3. Click the **Atelier 3D** toolbar icon to open the Side Panel.
4. Click the **Settings** gear icon, choose your provider (`Gemini`, `OpenAI`, `Anthropic`, or `Local` for Ollama / LM Studio — no API key needed), and click **Test Connection**.
5. Browse any clothing store, click **Capture Item** (and optionally open the brand's Size Guide modal and click **Snap Guide**), then mix and match outfits across designers!

## Development & Verification

```bash
npm run typecheck   # Strict TypeScript check
npm run test        # Vitest unit & integration suite (53 tests)
npm run build       # Production MV3 bundle -> dist/
npm run test:e2e    # Playwright headless-new Chromium extension E2E test
```
