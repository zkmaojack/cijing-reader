import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../app/airflow/airflow-copy.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { airflowCopy } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function compareShape(chinese, english, path = "copy") {
  assert.equal(typeof english, typeof chinese, path);
  if (typeof chinese === "string") {
    assert.ok(english.trim().length > 0, path);
    assert.doesNotMatch(english, /\p{Script=Han}/u, `${path} is not translated`);
    return;
  }
  assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort(), path);
  for (const key of Object.keys(chinese)) compareShape(chinese[key], english[key], `${path}.${key}`);
}

test("FlowLab has complete matching Chinese and English content", () => {
  compareShape(airflowCopy.zh, airflowCopy.en);
  assert.equal(airflowCopy.en.featureGroups.length, 4);
  assert.equal(airflowCopy.en.workflow.length, 3);
  assert.match(airflowCopy.en.noticeBody, /does not replace engineering-grade 3D CFD/);
  assert.match(airflowCopy.en.securityBody, /not Authenticode-signed/);
  assert.match(airflowCopy.en.securityBody, /Unknown publisher/);
});

test("FlowLab and the portfolio use the same language preference", async () => {
  const [flow, portfolio] = await Promise.all([
    readFile(new URL("../app/airflow/airflow-client.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/portfolio-client.tsx", import.meta.url), "utf8"),
  ]);
  const keyPattern = /LOCALE_STORAGE_KEY = "([^"]+)"/;
  assert.equal(flow.match(keyPattern)?.[1], "jack-mao-portfolio-locale");
  assert.equal(flow.match(keyPattern)?.[1], portfolio.match(keyPattern)?.[1]);
  assert.match(flow, /onClick=\{\(\) => setLocale\("zh"\)\}/);
  assert.match(flow, /onClick=\{\(\) => setLocale\("en"\)\}/);
  assert.match(flow, /34306BF5B1D5B7305752D698D1092C53AB5C4A855BAFB1E8AB956ABA32E37DDE/);
  assert.match(flow, /204B6A0EFF0FF6054EFF225502466AF599C81824A6F677354ADF5A065FD741E7/);
});
