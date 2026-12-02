import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../../../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);
const identityStep = workflow.split(
  "      - name: Check published client identity before any push\n",
)[1];
if (!identityStep) throw new Error("Missing deploy client identity step");
const identityScript = identityStep.split("        run: |\n")[1]?.split("      # `context:")[0];
if (!identityScript) throw new Error("Missing deploy client identity script");

// Only the registry boundary is fake; execute the workflow's actual Bash guard with real jq.
function inspect(client: string, registry: string, target = "api") {
  const result = spawnSync(
    "bash",
    [
      "-euo",
      "pipefail",
      "-c",
      `
    docker() {
      local image="\${!#}"
      if [[ "$image" != *"-$FIXTURE_TARGET:"* ]]; then
        echo 'manifest unknown' >&2
        return 1
      fi
      case "$FIXTURE_REGISTRY" in
        absent) echo 'manifest unknown' >&2; return 1 ;;
        not-found) echo "ERROR: docker.io/$image: not found" >&2; return 1 ;;
        command-missing) echo 'docker: command not found' >&2; return 127 ;;
        unavailable) echo 'registry unavailable' >&2; return 1 ;;
        invalid) echo 'not JSON' ;;
        missing) echo '{}' ;;
        *) printf '{"dev.fluxkit.client":"%s"}\\n' "$FIXTURE_REGISTRY" ;;
      esac
    }
    ${identityScript}
  `,
    ],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "test",
        FLUXKIT_CLIENT: client,
        IMAGE_PREFIX: "example/fluxkit",
        RELEASE_SHA: "a".repeat(40),
        FIXTURE_REGISTRY: registry,
        FIXTURE_TARGET: target,
      },
    },
  );
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

describe("deploy client identity (workflow Bash)", () => {
  it.each(["", "sample"])("continues for absent image tags (%s)", (client) => {
    expect(inspect(client, "absent").status).toBe(0);
  });

  it("recognizes a registry not-found error only for the inspected image", () => {
    expect(inspect("sample", "not-found").status).toBe(0);
  });

  it.each(["api", "storefront", "edge"])("checks a conflicting %s before any push", (target) => {
    const result = inspect("sample", "other", target);
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "was already published for client other; one SHA serves one client per environment",
    );
    expect(result.output).toContain(`-${target}:${"a".repeat(40)}`);
    expect(workflow.indexOf("Check published client identity")).toBeLessThan(
      workflow.indexOf("      - name: api image"),
    );
    expect(workflow.indexOf("docker/login-action")).toBeLessThan(
      workflow.indexOf("Check published client identity"),
    );
  });

  it.each(["api", "storefront", "edge"])("permits the matching %s client label", (target) => {
    expect(inspect("sample", "sample", target).status).toBe(0);
    expect(inspect("", "template", target).status).toBe(0);
  });

  it.each(["invalid", "unavailable", "command-missing"])(
    "refuses an unverifiable image (%s)",
    (registry) => {
      expect(inspect("sample", registry).status).toBe(1);
    },
  );

  it("treats an unlabeled image (published before ADR 0065) as a template build", () => {
    expect(inspect("", "missing").status).toBe(0);
    expect(inspect("sample", "missing").output).toContain("client template");
    expect(inspect("sample", "missing").status).toBe(1);
  });

  it("refuses a template/client collision", () => {
    expect(inspect("sample", "template").status).toBe(1);
    expect(inspect("", "sample").status).toBe(1);
  });

  it("refuses the reserved template client name in the release step", () => {
    const start = workflow.indexOf('          if [ "$FLUXKIT_CLIENT" = template ]; then');
    const end = workflow.indexOf('          echo "sha=$sha"', start);
    expect(start).toBeGreaterThan(0);
    const result = spawnSync("bash", ["-eu", "-c", workflow.slice(start, end)], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, NODE_ENV: "test", FLUXKIT_CLIENT: "template" },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("name template is reserved");
  });
});
