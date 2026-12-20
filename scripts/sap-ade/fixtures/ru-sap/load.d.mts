export interface RuSapPerson {
  readonly name: string;
  readonly user: string;
  readonly email: string;
}

export interface RuSapMeta {
  readonly locale: string;
  readonly description: string;
  readonly machineLabel: string;
  readonly systemMode: string;
  readonly people: ReadonlyArray<RuSapPerson>;
}

export interface RuSapProject {
  readonly slug: string;
  readonly title: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface RuSapThread {
  readonly project: string;
  readonly title: string;
  readonly prompt: string;
}

export interface RuSapObjectFixture {
  readonly type: "CLAS" | "INTF" | "PROG" | "INCL" | "FUGR" | "FUNC" | "DDLS" | "TABL" | "STRU";
  readonly apiType: string;
  readonly name: string;
  readonly devclass: string;
  readonly description: string;
  readonly lines?: ReadonlyArray<string>;
  readonly parts?: Readonly<Record<string, ReadonlyArray<string>>>;
}

export interface RuSapDdicField {
  readonly position: string;
  readonly fieldname: string;
  readonly keyflag: string;
  readonly datatype: string;
  readonly leng: string;
  readonly decimals: string;
  readonly domname: string;
  readonly rollname: string;
  readonly description: string;
}

export interface RuSapDdicFixture {
  readonly kind: "table" | "structure";
  readonly packageName: string;
  readonly description: string;
  readonly fields: ReadonlyArray<RuSapDdicField>;
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
}

export interface RuSapTransportObject {
  readonly pgmid: string;
  readonly type: string;
  readonly name: string;
  readonly devclass: string;
  readonly description: string;
}

export interface RuSapTransportFixture {
  readonly trkorr: string;
  readonly strkorr: string;
  readonly status: "D" | "R";
  readonly user: string;
  readonly text: string;
  readonly trfunction: "K" | "S";
  readonly targetSystem: string;
  readonly date: string;
  readonly time: string;
  readonly objects: ReadonlyArray<RuSapTransportObject>;
}

export interface RuSapLockScenario {
  readonly type: string;
  readonly name: string;
  readonly locked: boolean;
  readonly own: boolean;
  readonly owner: string;
  readonly code: string;
  readonly lockKey: string;
  readonly transaction: string;
  readonly timestamp: string;
  readonly message: string;
}

export interface RuSapFaultDefinition {
  readonly status?: number;
  readonly code: string;
  readonly message: string;
  readonly wwwAuthenticate?: string;
  readonly authObject?: string;
  readonly runtimeError?: string;
  readonly dumpId?: string;
  readonly transaction?: string;
  readonly owner?: string;
  readonly lockKey?: string;
  readonly defaultDelayMs?: number;
}

export interface RuSapFixturesData {
  readonly meta: RuSapMeta;
  readonly projects: ReadonlyArray<RuSapProject>;
  readonly threads: ReadonlyArray<RuSapThread>;
  readonly mock: {
    readonly transports: ReadonlyArray<{
      readonly id: string;
      readonly text: string;
      readonly owner: string;
      readonly status: string;
    }>;
    readonly atc: ReadonlyArray<{
      readonly object: string;
      readonly line: number;
      readonly prio: string;
      readonly text: string;
    }>;
    readonly abapUnit: {
      readonly testClass: string;
      readonly passed: number;
      readonly failed: number;
      readonly failing: string;
      readonly message: string;
    };
    readonly whereUsed: ReadonlyArray<{
      readonly object: string;
      readonly kind: string;
      readonly line: number;
    }>;
    readonly pullRequests: ReadonlyArray<{
      readonly number: number;
      readonly title: string;
      readonly author: string;
      readonly state: string;
      readonly transport: string;
      readonly reviewComment?: string;
      readonly reviewer?: string;
    }>;
  };
  readonly sap: {
    readonly system: {
      readonly id: string;
      readonly client: string;
      readonly label: string;
      readonly environment: string;
      readonly bridgeVersion: string;
      readonly transportPrefix: string;
      readonly primaryTransport: string;
      readonly secondaryTransport: string;
      readonly releasedTransport: string;
      readonly defaultUser: string;
      readonly profiles: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
        readonly system: string;
        readonly client: string;
        readonly environment: string;
        readonly readOnly: boolean;
        readonly verification: string;
      }>;
    };
    readonly packages: ReadonlyArray<{
      readonly name: string;
      readonly parent: string;
      readonly description: string;
    }>;
    readonly objects: ReadonlyArray<RuSapObjectFixture>;
    readonly classOverviews: Readonly<Record<string, Record<string, unknown>>>;
    readonly ddic: Readonly<Record<string, RuSapDdicFixture>>;
    readonly messageClasses: Readonly<
      Record<
        string,
        {
          readonly name: string;
          readonly type: string;
          readonly description: string;
          readonly languages: Readonly<
            Record<string, ReadonlyArray<{ readonly number: string; readonly text: string }>>
          >;
        }
      >
    >;
    readonly transports: ReadonlyArray<RuSapTransportFixture>;
    readonly historyMoments: ReadonlyArray<{
      readonly at: string;
      readonly trkorr: string;
      readonly text: string;
      readonly author: string;
      readonly parts: ReadonlyArray<string>;
      readonly wholeObject: boolean;
    }>;
    readonly atc: {
      readonly defaultVariant: string;
      readonly variants: ReadonlyArray<{
        readonly name: string;
        readonly description: string;
        readonly isDefault: boolean;
        readonly owner: string;
        readonly global: boolean;
      }>;
      readonly findings: ReadonlyArray<{
        readonly object: string;
        readonly objectType: string;
        readonly line: number;
        readonly priority: number;
        readonly prio: string;
        readonly checkId: string;
        readonly message: string;
      }>;
    };
    readonly abapUnit: {
      readonly testClass: string;
      readonly objectType: string;
      readonly objectName: string;
      readonly passed: number;
      readonly failed: number;
      readonly failing: string;
      readonly message: string;
      readonly tests: ReadonlyArray<{
        readonly name: string;
        readonly status: string;
        readonly durationMs: number;
        readonly message?: string;
      }>;
    };
    readonly whereUsed: ReadonlyArray<{
      readonly objectType: string;
      readonly objectName: string;
      readonly include: string;
      readonly kind: string;
      readonly line: number;
      readonly snippet: string;
    }>;
    readonly dumps: ReadonlyArray<Record<string, unknown>>;
    readonly operations: ReadonlyArray<Record<string, unknown>>;
    readonly writeScenarios: {
      readonly roundedCalcTotalLines: ReadonlyArray<string>;
      readonly partialWriteActivationError: string;
      readonly etagConflictMessage: string;
      readonly transportCheckWarning: string;
      readonly transportReleaseRejected: string;
    };
    readonly locks: {
      readonly defaultLockedScenario: RuSapLockScenario;
    };
    readonly faults: Readonly<Record<string, RuSapFaultDefinition>>;
  };
  readonly leakPattern: string;
  readonly turns: Record<string, unknown>;
}

export interface FixtureLeakHit {
  readonly match: string;
  readonly context: string;
}

export const meta: RuSapFixturesData["meta"];
export const projects: RuSapFixturesData["projects"];
export const threads: RuSapFixturesData["threads"];
export const mock: RuSapFixturesData["mock"];
export const sapFixtures: RuSapFixturesData["sap"];
export const leakPattern: RegExp;

export function loadRuSapFixtures(): RuSapFixturesData;
export function claudeTurns(): ReadonlyArray<Record<string, unknown>>;
export function findFixtureLeaks(input?: unknown): ReadonlyArray<FixtureLeakHit>;
export function assertNoFixtureLeaks(input?: unknown): void;
