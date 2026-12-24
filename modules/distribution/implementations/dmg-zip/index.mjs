import fs from "node:fs/promises";
import { macUninstaller } from "./uninstaller.mjs";

export function createDistribution({ target }) {
  const uninstaller = macUninstaller(target);

  return {
    builderPlatform: "MAC",
    builderTargets: ["dmg", "zip"],
    async finalizeArtifacts() {
      await fs.access(uninstaller.archive);
      return [uninstaller.archive];
    },
    config: {
      forceCodeSigning: true,
      afterSign: uninstaller.afterSign,
      dmg: {
        contents: [
          { type: "file", x: 130, y: 220 },
          { type: "link", x: 410, y: 220, path: "/Applications" },
          { type: "file", x: 270, y: 85, path: uninstaller.app },
        ],
      },
      artifactName:
        `ChatGPT-Desktop-Community-\${version}-${target.id}.\${ext}`,
      mac: {
        target: ["dmg", "zip"],
        icon: "assets/community-icon.icns",
        category: "public.app-category.developer-tools",
        type: "distribution",
        hardenedRuntime: true,
        notarize: true,
        strictVerify: true,
        preAutoEntitlements: true,
      },
    },
  };
}
