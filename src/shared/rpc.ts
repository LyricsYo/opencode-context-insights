import { Rpc } from "@opencode/plugin/rpc"
import { HEADERS_MANY_MAX, RPC_ID } from "./rpcContract.ts"

export { HEADERS_MANY_MAX, RPC_ID }

const emptyInput = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const sessionInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const chunkProperties = {
  part: { type: "string" },
  key: { type: "string" },
  offset: { type: "number" },
  limit: { type: "number" },
} as const

const scopeProperties = {
  sessionID: { type: "string" },
  stepID: { type: "string" },
  includeStep: { type: "boolean" },
  headerState: { type: "string" },
  headerAt: { type: "number" },
} as const

export const ContextRpc = Rpc.define({
  id: RPC_ID,
  events: {},
  methods: {
    hello: {
      input: emptyInput,
      output: { type: "object" } as const,
    },
    prices: {
      input: emptyInput,
      output: { type: "object" } as const,
    },
    snapshot: {
      input: sessionInput,
      output: { type: "object" } as const,
    },
    header: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, at: { type: "number" } },
        required: ["sessionID", "at"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    headers: {
      input: sessionInput,
      output: { type: "object" } as const,
    },
    headersMany: {
      input: {
        type: "object",
        properties: {
          sessionIDs: { type: "array", items: { type: "string" } },
        },
        required: ["sessionIDs"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    ingest: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          mode: { type: "string" },
          messages: { type: "array" },
          turnTotal: { type: "number" },
        },
        required: ["sessionID", "mode", "messages"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    hydrate: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    overview: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          children: { type: "array" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    analyze: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          children: { type: "array" },
          ...chunkProperties,
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    toolScan: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          recent: { type: "number" },
          ...chunkProperties,
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    fileList: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          recent: { type: "number" },
          stepID: { type: "string" },
          query: { type: "string" },
          filter: { type: "string" },
          sort: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    fileOps: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          recent: { type: "number" },
          path: { type: "string" },
          stepID: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID", "path"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    commandList: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          workspace: { type: "string" },
          recent: { type: "number" },
          stepID: { type: "string" },
          filter: { type: "string" },
          sort: { type: "string" },
          query: { type: "string" },
          program: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    browser: {
      input: {
        type: "object",
        properties: {
          ...scopeProperties,
          query: { type: "string" },
          flat: { type: "boolean" },
          openCategory: { type: "string" },
          focus: { type: "string" },
          sort: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID", "includeStep", "headerState"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    browserDetail: {
      input: {
        type: "object",
        properties: {
          ...scopeProperties,
          ids: { type: "array", items: { type: "string" } },
        },
        required: ["sessionID", "includeStep", "headerState", "ids"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    brief: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, stepID: { type: "string" } },
        required: ["sessionID", "stepID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    commandOutput: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, id: { type: "string" } },
        required: ["sessionID", "id"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    fleet: {
      input: {
        type: "object",
        properties: {
          currentID: { type: "string" },
          now: { type: "number" },
          sessions: { type: "array" },
          running: { type: "array", items: { type: "string" } },
        },
        required: ["currentID", "now", "sessions", "running"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
    fleetDetail: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      } as const,
      output: { type: "object" } as const,
    },
  },
})
