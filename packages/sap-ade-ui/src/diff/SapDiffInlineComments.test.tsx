import { parsePatchFiles, type DiffLineAnnotation, type FileDiffMetadata } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { buildDiffCommentAnchor } from "./diffComments";
import { SapDiffCodeView, type SapDiffAnnotationMetadata } from "./SapDiffCodeView";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

interface CapturedFileDiffCall {
  readonly hasLineAnnotationsProp: boolean;
  readonly lineAnnotations: readonly DiffLineAnnotation<SapDiffAnnotationMetadata>[] | undefined;
  readonly renderAnnotation:
    | ((
        annotation: DiffLineAnnotation<SapDiffAnnotationMetadata>,
        fileDiff: FileDiffMetadata,
      ) => ReactNode)
    | undefined;
  readonly options: FileDiffOptions<unknown, undefined> | undefined;
}

const capturedCalls: CapturedFileDiffCall[] = [];

const CapturingFileDiff: typeof FileDiff = (props) => {
  capturedCalls.push({
    hasLineAnnotationsProp: Object.prototype.hasOwnProperty.call(props, "lineAnnotations"),
    lineAnnotations: props.lineAnnotations as
      | readonly DiffLineAnnotation<SapDiffAnnotationMetadata>[]
      | undefined,
    renderAnnotation: props.renderAnnotation as CapturedFileDiffCall["renderAnnotation"],
    options: props.options as FileDiffOptions<unknown, undefined> | undefined,
  });
  return FileDiff(props);
};

const noop = () => {};

const samplePatch = [
  "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
  "--- a/zcl_order.clas.abap",
  "+++ b/zcl_order.clas.abap",
  "@@ -2,3 +2,3 @@",
  " DATA lv_a TYPE i.",
  "-lv_total = 1.",
  "+lv_total = 2.",
  " RETURN.",
  "",
].join("\n");

function createInlineCommentsFixture() {
  const fileDiff = parsePatchFiles(samplePatch, { throwOnError: true })[0]?.files[0];
  if (!fileDiff) throw new Error("Expected parsed sample FileDiffMetadata");
  const anchor = buildDiffCommentAnchor({
    path: "zcl_order.clas.abap",
    fileDiff,
    range: { start: 3, end: 3, side: "additions", endSide: "additions" },
    objectType: "CLAS",
    objectName: "ZCL_ORDER",
  });
  const baseProps = {
    FileDiffComponent: CapturingFileDiff,
    expandContext: false,
    files: [
      {
        fileDiff,
        path: "zcl_order.clas.abap",
        object: { type: "CLAS", name: "ZCL_ORDER" },
      },
    ],
    hiddenPaths: new Set<string>(),
    layout: "unified" as const,
    lineNumbers: true,
    onRendered: noop,
    requiredPaths: ["zcl_order.clas.abap"],
    wrap: false,
  };
  return { fileDiff, anchor, baseProps };
}

function renderCapturedFileDiff(element: ReactElement): CapturedFileDiffCall {
  capturedCalls.length = 0;
  renderToStaticMarkup(element);
  expect(capturedCalls).toHaveLength(1);
  return capturedCalls[0]!;
}

describe("SapDiffCodeView inline comments lineAnnotations contract", () => {
  it("always passes lineAnnotations as an array (never undefined) on initial empty render and on [comment] -> []", () => {
    const { anchor, baseProps } = createInlineCommentsFixture();
    const editableProps = {
      ...baseProps,
      enableComments: true,
      onCancelDraft: noop,
      onDeleteComment: noop,
      onSaveComment: noop,
      onStartComment: noop,
      onUpdateComment: noop,
    };

    // 1. Start without comments
    const initialCall = renderCapturedFileDiff(
      <SapDiffCodeView {...editableProps} comments={[]} />,
    );
    expect(initialCall.hasLineAnnotationsProp).toBe(true);
    expect(Array.isArray(initialCall.lineAnnotations)).toBe(true);
    expect(initialCall.lineAnnotations).toEqual([]);

    // 2. Render with one comment
    const withCommentCall = renderCapturedFileDiff(
      <SapDiffCodeView
        {...editableProps}
        comments={[{ ...anchor, id: "c-1", text: "Единственный комментарий" }]}
      />,
    );
    expect(withCommentCall.lineAnnotations).toHaveLength(1);

    // 3. Transition [comment] -> [] with enableComments still true
    const afterDeleteCall = renderCapturedFileDiff(
      <SapDiffCodeView {...editableProps} comments={[]} />,
    );
    expect(afterDeleteCall.hasLineAnnotationsProp).toBe(true);
    expect(Array.isArray(afterDeleteCall.lineAnnotations)).toBe(true);
    expect(afterDeleteCall.lineAnnotations).toEqual([]);
  });

  it("always passes lineAnnotations as [] on simultaneous enableComments: true -> false (readOnly: false -> true) + [comment] -> []", () => {
    const { fileDiff, anchor, baseProps } = createInlineCommentsFixture();

    const editableCall = renderCapturedFileDiff(
      <SapDiffCodeView
        {...baseProps}
        activeDraftAnchor={anchor}
        comments={[{ ...anchor, id: "c-1", text: "Комментарий перед закрытием" }]}
        enableComments
        onCancelDraft={noop}
        onDeleteComment={noop}
        onSaveComment={noop}
        onStartComment={noop}
        onUpdateComment={noop}
        readOnly={false}
      />,
    );
    expect(editableCall.lineAnnotations).toHaveLength(1);
    expect(editableCall.options?.enableLineSelection).toBe(true);
    expect(editableCall.options?.enableGutterUtility).toBe(true);

    // Simultaneous transition: enableComments true -> false (readOnly true) AND comments [c] -> []
    const readOnlyCall = renderCapturedFileDiff(
      <SapDiffCodeView
        {...baseProps}
        activeDraftAnchor={null}
        comments={[]}
        enableComments={false}
        readOnly
      />,
    );
    expect(readOnlyCall.hasLineAnnotationsProp).toBe(true);
    expect(Array.isArray(readOnlyCall.lineAnnotations)).toBe(true);
    expect(readOnlyCall.lineAnnotations).toEqual([]);
    expect(readOnlyCall.options?.enableLineSelection).toBeUndefined();
    expect(readOnlyCall.options?.enableGutterUtility).toBeUndefined();

    // Defensive check: empty annotation metadata yields null from renderAnnotation
    const emptyRender = readOnlyCall.renderAnnotation?.(
      {
        side: "additions",
        lineNumber: 3,
        metadata: { comments: [], hasDraft: false },
      },
      fileDiff,
    );
    expect(emptyRender).toBeNull();
  });
});
