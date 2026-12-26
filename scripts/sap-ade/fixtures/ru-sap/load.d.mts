type SRec<K extends string = string> = Readonly<Record<K, string>>;
type AnyRec = Record<string, unknown>;
type StrArr = ReadonlyArray<string>;
export type RuSapObjectFixture = SRec<"apiType" | "name" | "devclass" | "description"> & {
  readonly type: "CLAS" | "INTF" | "PROG" | "INCL" | "FUGR" | "FUNC" | "DDLS" | "TABL" | "STRU";
  readonly lines?: StrArr;
  readonly parts?: Readonly<Record<string, StrArr>>;
};
export type RuSapFixturesData = {
  readonly meta: SRec<"locale" | "description" | "machineLabel" | "systemMode"> & {
    readonly people: ReadonlyArray<SRec<"name" | "user" | "email">>;
  };
  readonly projects: ReadonlyArray<{
    readonly slug: string;
    readonly title: string;
    readonly files: SRec;
  }>;
  readonly threads: ReadonlyArray<SRec<"project" | "title" | "prompt">>;
  readonly mock: AnyRec;
  readonly sap: {
    readonly system: SRec<
      | "id"
      | "client"
      | "label"
      | "environment"
      | "bridgeVersion"
      | "transportPrefix"
      | "primaryTransport"
      | "secondaryTransport"
      | "releasedTransport"
      | "defaultUser"
    > & { readonly profiles: ReadonlyArray<AnyRec> };
    readonly packages: ReadonlyArray<SRec<"name" | "parent" | "description">>;
    readonly objects: ReadonlyArray<RuSapObjectFixture>;
    readonly classOverviews: Readonly<Record<string, AnyRec>>;
    readonly ddic: Readonly<Record<string, AnyRec>>;
    readonly messageClasses: Readonly<Record<string, AnyRec>>;
    readonly transports: ReadonlyArray<AnyRec>;
    readonly historyMoments: ReadonlyArray<AnyRec>;
    readonly atc: AnyRec;
    readonly abapUnit: AnyRec;
    readonly whereUsed: ReadonlyArray<AnyRec>;
    readonly dumps: ReadonlyArray<AnyRec>;
    readonly operations: ReadonlyArray<AnyRec>;
    readonly writeScenarios: SRec<
      | "partialWriteActivationError"
      | "etagConflictMessage"
      | "transportCheckWarning"
      | "transportReleaseRejected"
    > & { readonly roundedCalcTotalLines: StrArr };
    readonly locks: { readonly defaultLockedScenario: AnyRec };
    readonly faults: Readonly<Record<string, AnyRec>>;
  };
  readonly leakPattern: string;
  readonly turns: AnyRec;
};
export type FixtureLeakHit = SRec<"match" | "context">;
export const meta: RuSapFixturesData["meta"];
export const projects: RuSapFixturesData["projects"];
export const threads: RuSapFixturesData["threads"];
export const mock: RuSapFixturesData["mock"];
export const sapFixtures: RuSapFixturesData["sap"];
export const leakPattern: RegExp;
export function loadRuSapFixtures(): RuSapFixturesData;
export function claudeTurns(): ReadonlyArray<AnyRec>;
export function findFixtureLeaks(input?: unknown): ReadonlyArray<FixtureLeakHit>;
export function assertNoFixtureLeaks(input?: unknown): void;
