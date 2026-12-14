# Building and Installing the Robomate VS Code Extension

This guide covers compiling the TypeScript source, bundling with esbuild, creating the `.vsix` installer package, and installing the extension into Visual Studio Code.

---

## 1. Prerequisites

Ensure you have the following installed and available on your `PATH`:

* **Node.js** (v18 or higher recommended; v20 target)
* **npm**
* **Visual Studio Code** (with the `code` CLI command enabled)

Verify your environment:
```bash
node -v
npm -v
code --version
```

---

## 2. Install Dependencies

From the project root (`C:\workspace\vscode-robomate`), install required dev dependencies (`typescript`, `esbuild`, `@types/vscode`, `@types/node`):

```bash
cd C:/workspace/vscode-robomate
npm install
```

---

## 3. Compiling and Bundling

The project uses TypeScript for type checking and `esbuild` for fast production bundling into `dist/extension.js`.

### Full Production Build
Runs type-checking followed by esbuild bundling:
```bash
npm run compile
npm run build
```
*(The bundled output will be written to `dist/extension.js`)*.

### Development Watch Mode
To automatically recompile whenever you edit files in `src/`:
```bash
npm run watch
```

---

## 4. Packaging the Extension (`.vsix`)

To generate the standalone `.vsix` installation package, use `@vscode/vsce`:

```bash
npx @vscode/vsce package --allow-missing-repository
```

This creates:
```text
vscode-robomate-0.1.0.vsix
```

*(Note: The `--allow-missing-repository` flag allows packaging without requiring a public GitHub repository link in `package.json`).*

---

## 5. Installing the Extension in VS Code

### Method A: Command Line (Fastest)
Install or update the `.vsix` directly into your running VS Code environment:

```bash
code --install-extension vscode-robomate-0.1.0.vsix --force
```

Then reload VS Code to activate the changes:
* Press `Ctrl + Shift + P` (or `F1`)
* Type and select: **`Developer: Reload Window`**

### Method B: VS Code GUI
1. Open Visual Studio Code.
2. Open the **Extensions** view (`Ctrl + Shift + X`).
3. Click the **`...`** (Views and More Actions) menu in the top right of the Extensions panel.
4. Select **`Install from VSIX...`**.
5. Browse to `C:\workspace\vscode-robomate\vscode-robomate-0.1.0.vsix` and click **Install**.
6. Reload VS Code when prompted.

---

## 6. Testing & Debugging (F5 Mode)

To test changes interactively without packaging:

1. Open `C:\workspace\vscode-robomate` in VS Code.
2. Press `F5` (or go to **Run and Debug** and click **Run Extension**).
3. A new **Extension Development Host** window will open with the latest extension code loaded in debug mode.
