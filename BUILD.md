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

## 3. Quick One-Command Build & Install

To compile, bundle, package the `.vsix`, and install it directly into VS Code in a single command:

```bash
npm run rebuild
```

---

## 4. Manual Step-by-Step Build

If you prefer to run the steps individually:

### Step 1: Compile and Bundle
```bash
npm run compile
npm run build
```

### Step 2: Package the `.vsix` Installer
```bash
npx @vscode/vsce package --allow-missing-repository
```
This creates `vscode-robomate-0.1.0.vsix`.

*(Note: The `--allow-missing-repository` flag allows packaging without requiring a public repository field in `package.json`).*

### Step 3: Development Watch Mode (Optional)
To automatically recompile whenever you edit files in `src/`:
```bash
npm run watch
```

---

## 5. Installing the Extension in VS Code

### Method A: Command Line (Fastest)
Install or update the `.vsix` directly into your running VS Code environment:

```bash
npm run install-ext
```

Or manually:
```bash
NODE_OPTIONS="--no-deprecation" code --install-extension vscode-robomate-0.1.0.vsix --force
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
