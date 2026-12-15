import path from "node:path";
import { fileURLToPath } from "node:url";

export const name = "work-environment";
export const inject = ["shellEnv"];

export function apply(context) {
  const projectDirectory = path.dirname(fileURLToPath(import.meta.url));
  context.shellEnv.register({
    name: "local-office-runtime",
    variables: {
      DSH_WORK_PYTHON: { description: "Absolute Python executable for the installed local Office toolkit." },
    },
    resolve: () => ({
      DSH_WORK_PYTHON: path.join(projectDirectory, ".venv-work", "Scripts", "python.exe"),
    }),
  });
}
