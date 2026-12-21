import { describe, expect, it } from "vite-plus/test";
import type { SettingsProfile } from "../models";
import { SapRpcError } from "../sapApiClient";
import {
  formatProfileChoiceLabel,
  describeSapBindingError,
  projectProfileChoices,
  remainingUndoMs,
  SAP_PROFILE_UNDO_MS,
  shouldInvalidateUndoOnBinding,
  type SapProfileUndoState,
} from "./SapProfileSwitcher";

function makeProfile(overrides: Partial<SettingsProfile> = {}): SettingsProfile {
  return {
    id: "erp-dev",
    label: "ERP-DEV",
    system: "DEV-SYS",
    client: "100",
    baseUrl: "https://sap.internal.example",
    git: null,
    verification: "verified",
    credentialMode: "files",
    userFile: "/secret/user.txt",
    passwordFile: "/secret/pass.txt",
    defaultEnv: "DEV",
    availableEnvs: ["DEV"],
    ...overrides,
  };
}

function makeRpcError(code: string, httpStatus = 409, message = "server error"): SapRpcError {
  return new SapRpcError({
    code,
    httpStatus,
    message,
    deterministicRejection: true,
  });
}

describe("projectProfileChoices", () => {
  it("projects only non-secret fields and enforces core verification rule", () => {
    const choices = projectProfileChoices([
      makeProfile({
        id: "erp-landscape",
        label: "ERP-LANDSCAPE",
        availableEnvs: ["PRD", "DEV", "TEST", "DEV"],
      }),
      makeProfile({
        id: "erp-unverified",
        label: "ERP-NEW",
        verification: "unverified",
        availableEnvs: ["DEV"],
      }),
      makeProfile({
        id: "erp-empty-envs",
        label: "ERP-EMPTY",
        verification: "verified",
        availableEnvs: [],
      }),
    ]);

    expect(choices).toEqual([
      {
        id: "erp-landscape",
        label: "ERP-LANDSCAPE",
        availableEnvs: ["DEV", "TEST", "PRD"],
        verified: true,
      },
      {
        id: "erp-unverified",
        label: "ERP-NEW",
        availableEnvs: ["DEV"],
        verified: false,
      },
      {
        id: "erp-empty-envs",
        label: "ERP-EMPTY",
        availableEnvs: [],
        verified: false,
      },
    ]);

    for (const choice of choices) {
      expect(Object.keys(choice).sort()).toEqual(["availableEnvs", "id", "label", "verified"]);
    }
  });

  it("disambiguates duplicate profile labels by system and falls back to id when system also matches", () => {
    const choices = projectProfileChoices([
      makeProfile({ id: "erp-1", label: "SAP ERP", system: "S4D" }),
      makeProfile({ id: "erp-2", label: "SAP ERP", system: "EWM" }),
      makeProfile({ id: "dup-a", label: "Same Both", system: "QAS" }),
      makeProfile({ id: "dup-b", label: "Same Both", system: "QAS" }),
      makeProfile({ id: "unique", label: "Unique", system: "PRD" }),
    ]);

    expect(choices.map((c) => formatProfileChoiceLabel(c))).toEqual([
      "SAP ERP (S4D)",
      "SAP ERP (EWM)",
      "Same Both (QAS / dup-a)",
      "Same Both (QAS / dup-b)",
      "Unique",
    ]);
    expect(choices[4]?.disambiguator).toBeUndefined();
  });
});

describe("describeSapBindingError", () => {
  it("maps every #91 §3 hard block code 1-to-1 without sandbox or owner collapse", () => {
    const pr = describeSapBindingError(makeRpcError("BINDING_PR_ACTIVE"), "set");
    expect(pr.message).toContain("открыт SAP PR");
    expect(pr.actionKind).toBe("open_pr");
    expect(pr.actionLabel).toBe("Открыть PR");
    expect(pr.showNewThread).toBe(true);
    expect(pr.newThreadHint).toBe("Чтобы работать с другим профилем, откройте новый тред");

    const busy = describeSapBindingError(makeRpcError("BINDING_BUSY"), "set");
    expect(busy.actionKind).toBe("open_operation");
    expect(busy.actionLabel).toBe("Открыть операцию");
    expect(busy.showNewThread).toBe(true);

    const plan = describeSapBindingError(makeRpcError("BINDING_PLAN_PENDING"), "set");
    expect(plan.message).not.toContain("Публикация");
    expect(plan.actionKind).toBe("open_plan");
    expect(plan.actionLabel).toBe("Открыть план");
    expect(plan.showNewThread).toBe(true);

    const transport = describeSapBindingError(makeRpcError("BINDING_TRANSPORT_OPEN"), "set");
    expect(transport.actionKind).toBe("check_transport");
    expect(transport.actionLabel).toBe("Проверить транспорт");

    const unknownState = describeSapBindingError(makeRpcError("BINDING_STATE_UNKNOWN"), "set");
    expect(unknownState.actionKind).toBe("refresh");
    expect(unknownState.actionLabel).toBe("Обновить");

    const ownerReq = describeSapBindingError(makeRpcError("BINDING_OWNER_REQUIRED"), "set");
    expect(ownerReq.actionKind).toBe("assign_owner");
    expect(ownerReq.actionLabel).toBe("Назначить тред-владелец");
    expect(ownerReq.subNote).toBe("Работа останется в исходной SAP-системе.");

    const ownerUnavail = describeSapBindingError(makeRpcError("BINDING_OWNER_UNAVAILABLE"), "set");
    expect(ownerUnavail.actionKind).toBe("assign_new_owner");
    expect(ownerUnavail.actionLabel).toBe("Назначить нового владельца");
    expect(ownerUnavail.message).not.toBe(ownerReq.message);

    const targetUnknown = describeSapBindingError(
      makeRpcError("BINDING_WORK_TARGET_UNKNOWN"),
      "set",
    );
    expect(targetUnknown.actionKind).toBe("open_history");
    expect(targetUnknown.actionLabel).toBe("Открыть историю");
    expect(targetUnknown.actionLabel).not.toContain("владельца");

    const mismatch = describeSapBindingError(makeRpcError("BINDING_OWNER_MISMATCH"), "set");
    expect(mismatch.actionKind).toBe("select_thread");
    expect(mismatch.actionLabel).toBe("Выбрать тред");
    expect(mismatch.showNewThread).toBe(true);
    expect(mismatch.newThreadHint).toBeUndefined();
    expect(mismatch.message).toContain("исходного проекта, каталога и SAP-системы");
  });

  it("distinguishes TEST_READ_ONLY vs PRD_READ_ONLY, undo errors, unsupported server, and unknown codes", () => {
    expect(describeSapBindingError(makeRpcError("TEST_READ_ONLY"), "set").message).toBe(
      "В TEST разрешено только чтение. Для записи выберите DEV.",
    );
    expect(describeSapBindingError(makeRpcError("PRD_READ_ONLY"), "set").message).toBe(
      "В PRD разрешено только чтение. Для записи выберите DEV.",
    );

    const staleUndo = describeSapBindingError(makeRpcError("BINDING_STALE"), "undo");
    expect(staleUndo.message).toBe("Профиль уже изменён. Отмена недоступна");
    expect(staleUndo.shouldRefreshBinding).toBe(true);

    const staleSet = describeSapBindingError(makeRpcError("BINDING_STALE"), "set");
    expect(staleSet.message).not.toBe(staleUndo.message);
    expect(staleSet.shouldRefreshBinding).toBe(true);

    const expiredUndo = describeSapBindingError(makeRpcError("BINDING_UNDO_EXPIRED"), "undo");
    expect(expiredUndo.message).toBe("Время для отмены истекло");
    expect(expiredUndo.shouldRefreshBinding).toBe(true);

    const unsupported = describeSapBindingError(
      makeRpcError("unknown_method", 404, "unknown method sap.binding.get"),
      "read_binding",
    );
    expect(unsupported.message).toBe("Обновите сервер для выбора профиля SAP");
    expect(unsupported.disableWrites).toBe(true);

    const forbidden = describeSapBindingError(makeRpcError("FORBIDDEN", 403), "set");
    expect(forbidden.disableWrites).toBe(true);

    const scopeMismatch = describeSapBindingError(
      makeRpcError("THREAD_SCOPE_MISMATCH", 403),
      "read_binding",
    );
    expect(scopeMismatch.disableWrites).toBe(true);
    expect(scopeMismatch.actionKind).toBe("reopen_thread");
    expect(scopeMismatch.actionLabel).toBe("Открыть тред заново");

    const writeForbidden = describeSapBindingError(
      makeRpcError("LANDSCAPE_WRITE_FORBIDDEN", 403),
      "set",
    );
    expect(writeForbidden.isUnknownFallback).toBeUndefined();
    expect(writeForbidden.shouldRefreshBinding).toBeUndefined();

    const futureCode = describeSapBindingError(makeRpcError("FUTURE_CORE_CODE_999", 409), "set");
    expect(futureCode.message).toBe(
      "Не удалось выполнить действие. Проверьте текущий профиль треда",
    );
    expect(futureCode.shouldRefreshBinding).toBe(true);
    expect(futureCode.isUnknownFallback).toBe(true);

    const lostSet = describeSapBindingError(
      new SapRpcError({
        code: "timeout",
        httpStatus: 0,
        message: "timeout",
        deterministicRejection: false,
      }),
      "set",
    );
    expect(lostSet.message).toBe("Не удалось проверить смену профиля");
    expect(lostSet.shouldRefreshBinding).toBe(true);

    const lostUndo = describeSapBindingError(
      new SapRpcError({
        code: "network_error",
        httpStatus: 0,
        message: "offline",
        deterministicRejection: false,
      }),
      "undo",
    );
    expect(lostUndo.message).toBe("Не удалось проверить результат отмены");
    expect(lostUndo.shouldRefreshBinding).toBe(true);

    expect(
      describeSapBindingError(
        makeRpcError("sap_unreachable", 503, "Нет связи с SAP"),
        "read_binding",
      ).message,
    ).toBe("Нет связи с SAP");
  });
});

describe("monotonic 5s Undo helpers", () => {
  const baseUndo: SapProfileUndoState = {
    environmentId: "env-1",
    threadId: "t-1",
    previousProfileId: "erp-dev",
    nextProfileId: "erp-test",
    nextLabel: "ERP-TEST",
    version: 12,
    receivedAtMs: 1000,
    deadlineMs: 1000 + SAP_PROFILE_UNDO_MS,
  };

  it("uses monotonic elapsed ms strictly (4999ms valid, 5000ms expired)", () => {
    expect(remainingUndoMs(baseUndo, 1000)).toBe(5000);
    expect(remainingUndoMs(baseUndo, 5999)).toBe(1);
    expect(remainingUndoMs(baseUndo, 6000)).toBe(0);
    expect(remainingUndoMs(baseUndo, 99999)).toBe(0);
  });

  it("keeps Undo on equal version, discards lower version, invalidates on newer version even for same profile", () => {
    expect(
      shouldInvalidateUndoOnBinding(baseUndo, {
        threadId: "t-1",
        version: 12,
        profileId: "erp-test",
        source: "manual",
        mode: "bound",
        mixed: false,
      }),
    ).toBe(false);

    expect(
      shouldInvalidateUndoOnBinding(baseUndo, {
        threadId: "t-1",
        version: 11,
        profileId: "erp-dev",
        source: "manual",
        mode: "bound",
        mixed: false,
      }),
    ).toBe(false);

    expect(
      shouldInvalidateUndoOnBinding(baseUndo, {
        threadId: "t-1",
        version: 13,
        profileId: "erp-test",
        source: "manual",
        mode: "bound",
        mixed: false,
      }),
    ).toBe(true);
  });
});
