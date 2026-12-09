import * as assert from "node:assert";
import { SelectableTestFile, resolveSelectedTestPlan } from "../src/runtime/testSelection";

describe("vscode-mdl Test Selection Plan (A1)", () => {
  const files: SelectableTestFile[] = [
    {
      id: "file:///a.test.mdl",
      children: [
        { id: "file:///a.test.mdl::TEST-1", label: "TEST-1" },
        { id: "file:///a.test.mdl::TEST-2", label: "TEST-2" },
        { id: "file:///a.test.mdl::TEST-3", label: "TEST-3" },
      ],
    },
    {
      id: "file:///b.test.mdl",
      children: [{ id: "file:///b.test.mdl::TEST-B1", label: "TEST-B1" }],
    },
  ];

  it("selects a single child without marking siblings as selected", () => {
    const plan = resolveSelectedTestPlan(files, [
      { id: "file:///a.test.mdl::TEST-2", parent: { id: "file:///a.test.mdl" } },
    ]);
    assert.deepStrictEqual(plan, [
      {
        fileId: "file:///a.test.mdl",
        selectedChildIds: ["file:///a.test.mdl::TEST-2"],
        selectedChildLabels: ["TEST-2"],
        isPartial: true,
      },
    ]);
  });

  it("selects multiple children across files", () => {
    const plan = resolveSelectedTestPlan(files, [
      { id: "file:///a.test.mdl::TEST-1", parent: { id: "file:///a.test.mdl" } },
      { id: "file:///a.test.mdl::TEST-3", parent: { id: "file:///a.test.mdl" } },
      { id: "file:///b.test.mdl::TEST-B1", parent: { id: "file:///b.test.mdl" } },
    ]);
    assert.deepStrictEqual(plan, [
      {
        fileId: "file:///a.test.mdl",
        selectedChildIds: ["file:///a.test.mdl::TEST-1", "file:///a.test.mdl::TEST-3"],
        selectedChildLabels: ["TEST-1", "TEST-3"],
        isPartial: true,
      },
      {
        fileId: "file:///b.test.mdl",
        selectedChildIds: ["file:///b.test.mdl::TEST-B1"],
        selectedChildLabels: ["TEST-B1"],
        isPartial: false,
      },
    ]);
  });

  it("handles parent file selection with excluded children", () => {
    const plan = resolveSelectedTestPlan(
      files,
      [{ id: "file:///a.test.mdl" }],
      [{ id: "file:///a.test.mdl::TEST-2", parent: { id: "file:///a.test.mdl" } }]
    );
    assert.deepStrictEqual(plan, [
      {
        fileId: "file:///a.test.mdl",
        selectedChildIds: ["file:///a.test.mdl::TEST-1", "file:///a.test.mdl::TEST-3"],
        selectedChildLabels: ["TEST-1", "TEST-3"],
        isPartial: true,
      },
    ]);
  });

  it("handles overlapping parent + child selections without duplicating runs", () => {
    const plan = resolveSelectedTestPlan(files, [
      { id: "file:///a.test.mdl" },
      { id: "file:///a.test.mdl::TEST-1", parent: { id: "file:///a.test.mdl" } },
    ]);
    assert.deepStrictEqual(plan, [
      {
        fileId: "file:///a.test.mdl",
        selectedChildIds: [
          "file:///a.test.mdl::TEST-1",
          "file:///a.test.mdl::TEST-2",
          "file:///a.test.mdl::TEST-3",
        ],
        selectedChildLabels: ["TEST-1", "TEST-2", "TEST-3"],
        isPartial: false,
      },
    ]);
  });

  it("skips a file when all of its children are excluded", () => {
    const plan = resolveSelectedTestPlan(
      files,
      undefined,
      [{ id: "file:///b.test.mdl::TEST-B1", parent: { id: "file:///b.test.mdl" } }]
    );
    assert.strictEqual(plan.length, 1);
    assert.strictEqual(plan[0].fileId, "file:///a.test.mdl");
  });
});
