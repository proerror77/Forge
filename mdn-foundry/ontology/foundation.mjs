// ===========================================================================
// MDNCompany v0.10.0 — Foundation Module
// Shared properties, ValueTypes, StructTypes, type groups, core interfaces,
// schema-level data classifications, Scenario merge contracts, and cross-domain functions.
// ===========================================================================

export const MDN_COMPANY_ONTOLOGY_ID = "MDNCompany";
export const MDN_COMPANY_ONTOLOGY_VERSION = "0.10.10";

export const valueTypes = [
  {
    apiName: 'IsoTimestamp',
    version: '1.0.0',
    description: '带时区的 ISO-8601 时间戳',
    schema: { type: 'string', format: 'date-time' },
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  },
  {
    apiName: 'CurrencyCode',
    version: '1.0.0',
    description: 'ISO-4217 货币代码（如 USD / CNY / HKD / EUR）',
    schema: { type: 'string', minLength: 3, maxLength: 8 },
    typeClasses: [{ kind: 'commercial', name: 'currency' }],
  },
  {
    apiName: 'DataScope',
    version: '1.0.0',
    description: '统一行级披露边界枚举（含 public_safe / company_internal / project_restricted / client_confidential / executive_only）',
    schema: {
      type: 'string',
      enum: ['public_safe', 'company_internal', 'project_restricted', 'client_confidential', 'executive_only'],
    },
    typeClasses: [{ kind: 'security', name: 'row-policy-attribute' }],
  },
  {
    apiName: 'ExternalUrl',
    version: '1.0.0',
    description: '标准外部 HTTPS/HTTP 资源地址',
    schema: { type: 'string', format: 'uri', maxLength: 2000 },
    typeClasses: [{ kind: 'reference', name: 'url' }],
  },
];

export const structTypes = [
  {
    apiName: 'AuditTrailMetadata',
    description: '扁平标量来源审计元数据结构（来源系统、外部主键、版本与确认态）',
    fields: {
      sourceSystem: { type: 'string', minLength: 1, maxLength: 100 },
      sourceId: { type: 'string', minLength: 1, maxLength: 200 },
      sourceVersion: { type: 'string', minLength: 1, maxLength: 200 },
      occurredAt: { type: 'string', format: 'date-time' },
      confirmationState: {
        type: 'string',
        enum: ['unconfirmed', 'provisional', 'confirmed', 'superseded', 'revoked'],
      },
    },
    required: ['sourceSystem', 'sourceId'],
    mainField: 'sourceSystem',
    typeClasses: [{ kind: 'provenance', name: 'audit-trail' }],
  },
];

/**
 * Schema-level Foundry data protection classifications applied to sensitive
 * MDNCompany types and properties so external egress (e.g. embedTextExternal)
 * respects native classification enforcement.
 */
export const MDN_CLASSIFICATIONS = Object.freeze({
  redactedSummary: Object.freeze({ sensitivity: "INTERNAL", compartments: [] }),
  communications: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["communications"] }),
  externalDispatch: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["external_dispatch"] }),
  commercialFinance: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["commercial_finance"] }),
  contactPii: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["contact_pii"] }),
  clientDelivery: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["client_delivery"] }),
  executiveReporting: Object.freeze({ sensitivity: "CONFIDENTIAL", compartments: ["executive_reporting"] }),
});

export const sharedProperties = [
  {
    "description": "稳定标识",
    "schema": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "required": true,
    "typeClasses": [
      {
        "kind": "identity",
        "name": "primary-key"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "identity"
    },
    "apiName": "id"
  },
  {
    "description": "显示名称",
    "schema": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "required": true,
    "typeClasses": [
      {
        "kind": "identity",
        "name": "display-title"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "identity"
    },
    "apiName": "name"
  },
  {
    "description": "来源系统",
    "schema": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "required": false,
    "typeClasses": [
      {
        "kind": "provenance",
        "name": "source-system"
      },
      {
        "kind": "provenance",
        "name": "source-tracking"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "sourceSystem"
  },
  {
    "description": "来源稳定标识",
    "schema": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "required": false,
    "typeClasses": [
      {
        "kind": "provenance",
        "name": "source-id"
      },
      {
        "kind": "provenance",
        "name": "source-tracking"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "sourceId"
  },
  {
    "description": "来源修订或内容摘要",
    "schema": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "required": false,
    "typeClasses": [
      {
        "kind": "provenance",
        "name": "source-version"
      },
      {
        "kind": "provenance",
        "name": "source-tracking"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "sourceVersion"
  },
  {
    "description": "事实发生时间",
    "schema": {
      "type": "string",
      "format": "date-time"
    },
    "required": false,
    "format": {
      "kind": "date",
      "locale": "zh-CN"
    },
    "typeClasses": [
      {
        "kind": "temporal",
        "name": "occurred-at"
      },
      {
        "kind": "temporal",
        "name": "timestamp"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "occurredAt"
  },
  {
    "description": "首次记录时间（创建后不可篡改）",
    "schema": {
      "type": "string",
      "format": "date-time"
    },
    "required": false,
    "format": {
      "kind": "date",
      "locale": "zh-CN"
    },
    "typeClasses": [
      {
        "kind": "temporal",
        "name": "recorded-at"
      },
      {
        "kind": "temporal",
        "name": "timestamp"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "recordedAt"
  },
  {
    "description": "最后更新时间",
    "schema": {
      "type": "string",
      "format": "date-time"
    },
    "required": false,
    "format": {
      "kind": "date",
      "locale": "zh-CN"
    },
    "typeClasses": [
      {
        "kind": "temporal",
        "name": "updated-at"
      },
      {
        "kind": "temporal",
        "name": "timestamp"
      }
    ],
    "renderHints": {
      "group": "provenance"
    },
    "apiName": "updatedAt"
  },
  {
    "description": "确认状态",
    "schema": {
      "type": "string",
      "enum": [
        "unconfirmed",
        "provisional",
        "confirmed",
        "superseded",
        "revoked"
      ]
    },
    "required": false,
    "typeClasses": [
      {
        "kind": "hubble",
        "name": "status"
      },
      {
        "kind": "formatting",
        "name": "badge"
      },
      {
        "kind": "governance",
        "name": "confirmation-state"
      }
    ],
    "renderHints": {
      "badge": true,
      "tone": "status",
      "group": "governance"
    },
    "apiName": "confirmationState"
  },
  {
    "description": "结构化到期时间",
    "schema": {
      "type": "string",
      "format": "date-time"
    },
    "required": false,
    "format": {
      "kind": "date",
      "locale": "zh-CN"
    },
    "typeClasses": [
      {
        "kind": "temporal",
        "name": "deadline"
      },
      {
        "kind": "temporal",
        "name": "timestamp"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "schedule"
    },
    "apiName": "dueAt"
  }
];

export const typeGroups = [
  {
    "apiName": "CrmMasterData",
    "displayName": "CRM 关系与商机主数据",
    "description": "外部 CRM 同步与人工核实的组织、联系人、商机、接触证据与跨渠道沟通线索摄入单",
    "objectTypes": [
      "Organization",
      "Person",
      "Opportunity",
      "Evidence",
      "CommunicationIntake",
      "OutreachThread",
      "SalesCollateralRequest"
    ]
  },
  {
    "apiName": "DeliveryGovernance",
    "displayName": "项目交付与验收闭环",
    "description": "项目边界、承诺、多项验收标准、交付版本与独立验收结论",
    "objectTypes": [
      "Project",
      "Commitment",
      "AcceptanceCriterion",
      "DeliverableVersion",
      "AcceptanceReview"
    ]
  },
  {
    "apiName": "ExecutionAndDecisions",
    "displayName": "执行阻塞、经营决策、公司行程与外部受控动作",
    "description": "执行工作项、Blockable 依赖阻塞、经营决定事项、公司业务排期行程与飞书/GWS 外部动作审计单",
    "objectTypes": [
      "WorkItem",
      "Dependency",
      "Decision",
      "ScheduleEvent",
      "ExternalDispatch"
    ]
  },
  {
    "apiName": "CommercialAndAssets",
    "displayName": "商业节点与公司资产",
    "description": "合同款项节点与公司可复用产品/工具资产",
    "objectTypes": [
      "CommercialMilestone",
      "Asset"
    ]
  },
  {
    "apiName": "FederatedReporting",
    "displayName": "跨项目联邦摘要",
    "description": "EIGOS / TOC / 客户独立项目本体获准发布的经营摘要",
    "objectTypes": [
      "ProjectSummary"
    ]
  },
  {
    "apiName": "SeoGeoGrowth",
    "displayName": "SEO / GEO 增长与站外实体闭环",
    "description": "官网规范页面数字孪生、买家意图 Query Fan-Out 词簇、多平台 GEO 观测、站外实体资产与决策驱动增长假设闭环",
    "objectTypes": [
      "WebPage",
      "BuyerIntentCluster",
      "GeoCitationRun",
      "DistributionAsset",
      "GrowthHypothesis"
    ]
  },
  {
    "apiName": "OperationalSupport",
    "displayName": "运维支持与采集审计（隐藏支撑层）",
    "description": "默认隐藏的平台内部同步信号与采集完整性遥测审计记录，避免污染业务 Evidence 账本",
    "objectTypes": [
      "FeishuTaskCompletionSignal",
      "OperationalTelemetryRecord"
    ]
  }
];

export const interfaceTypes = [
  {
    "apiName": "ProvenanceTracked",
    "description": "具备统一来源溯源、不可变首次记录时间、更新时间与确认状态的对象接口",
    "properties": {
      "sourceSystem": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "sourceSystem"
      },
      "sourceId": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "sourceId"
      },
      "sourceVersion": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "sourceVersion"
      },
      "occurredAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "occurredAt"
      },
      "recordedAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "recordedAt"
      },
      "updatedAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "updatedAt"
      },
      "confirmationState": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "confirmationState"
      }
    },
    "typeClasses": [
      {
        "kind": "role",
        "name": "lineage"
      },
      {
        "kind": "domain",
        "name": "governance"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "provenance"
    },
    "optionalProperties": [],
    "links": {},
    "actions": {}
  },
  {
    "apiName": "Accountable",
    "description": "具备规范责任人链接（accountablePerson → Person）的对象接口",
    "properties": {},
    "typeClasses": [
      {
        "kind": "role",
        "name": "accountability"
      },
      {
        "kind": "domain",
        "name": "governance"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "ownership"
    },
    "optionalProperties": [],
    "links": {
      "accountablePerson": {
        "target": "Person",
        "cardinality": "one",
        "required": false
      }
    },
    "actions": {}
  },
  {
    "apiName": "Blockable",
    "description": "可被前置依赖或阻塞关系（Dependency）阻断的业务对象接口",
    "properties": {
      "id": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "id"
      },
      "name": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "name"
      }
    },
    "typeClasses": [
      {
        "kind": "role",
        "name": "execution-gate"
      },
      {
        "kind": "domain",
        "name": "delivery"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "execution"
    },
    "optionalProperties": [],
    "links": {
      "blockingDependencies": {
        "target": "Dependency",
        "cardinality": "many",
        "required": true
      }
    },
    "actions": {
      "recordBlocker": {
        "parameters": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 80,
              "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
            },
            "name": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            },
            "kind": {
              "type": "string",
              "enum": [
                "blocks",
                "requires_input",
                "depends_on",
                "external_wait"
              ]
            },
            "target": {
              "type": "object",
              "properties": {
                "type": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              },
              "required": [
                "type",
                "id"
              ],
              "additionalProperties": false
            },
            "reason": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            },
            "project": {
              "type": "object",
              "properties": {
                "type": {
                  "type": "string",
                  "enum": [
                    "Project"
                  ]
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              },
              "required": [
                "type",
                "id"
              ],
              "additionalProperties": false
            },
            "blockerOwnerPerson": {
              "type": "object",
              "properties": {
                "type": {
                  "type": "string",
                  "enum": [
                    "Person"
                  ]
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200
                }
              },
              "required": [
                "type",
                "id"
              ],
              "additionalProperties": false
            },
            "sourceSystem": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            },
            "sourceId": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            },
            "sourceVersion": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            },
            "occurredAt": {
              "type": "string",
              "format": "date-time"
            },
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            }
          },
          "required": [
            "id",
            "name",
            "kind",
            "target",
            "reason"
          ],
          "additionalProperties": false
        },
        "objectParameters": {
          "target": "Blockable"
        },
        "required": true
      }
    }
  }
];

export function buildScenarioMergeAction(objectTypes, linkTypes) {
  return {
    "apiName": "MergeScenarioProposal",
    "description": "将已审阅批准的 Scenario 变更提案原子合并至 MDNCompany 实时账本",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "action-kind",
        "name": "scenario-merge"
      },
      {
        "kind": "governance",
        "name": "hitl-gated"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "scenarioId": {
          "type": "string",
          "format": "uuid"
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        }
      },
      "required": [
        "scenarioId",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [],
    "rules": [
      {
        "op": "applyScenario",
        "scenario": {
          "parameter": "scenarioId"
        },
        "expectedRevision": {
          "parameter": "expectedRevision"
        },
        "objectTypes": [...objectTypes],
        "linkTypes": [...linkTypes]
      }
    ],
    "result": {
      "type": "OntologyScenario",
      "id": {
        "parameter": "scenarioId"
      }
    }
  };
}

export const communicationIntakeMergeAction = {
  "apiName": "MergeCommunicationIntakeConsultation",
  "description": "将经独立审阅人批准的沟通线索 AIP 会诊 Scenario 提案原子合并至 MDNCompany 实时账本",
  "typeClasses": [
    {
      "kind": "domain",
      "name": "commercial"
    },
    {
      "kind": "action-kind",
      "name": "scenario-merge"
    },
    {
      "kind": "governance",
      "name": "hitl-gated"
    },
    {
      "kind": "governance",
      "name": "operator-exclusive"
    }
  ],
  "renderHints": {
    "prominent": true,
    "category": "commercial",
    "confirmRequired": true
  },
  "parameters": {
    "type": "object",
    "properties": {
      "intake": {
        "type": "object",
        "properties": {
          "type": {
            "type": "string",
            "enum": [
              "CommunicationIntake"
            ]
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          }
        },
        "required": [
          "type",
          "id"
        ],
        "additionalProperties": false
      },
      "scenarioId": {
        "type": "string",
        "format": "uuid"
      },
      "revision": {
        "type": "integer",
        "minimum": 1
      }
    },
    "required": [
      "intake",
      "scenarioId",
      "revision"
    ],
    "additionalProperties": false
  },
  "objectParameters": {
    "intake": "CommunicationIntake"
  },
  "submissionCriteria": [],
  "rules": [
    {
      "op": "applyScenario",
      "scenario": {
        "parameter": "scenarioId"
      },
      "expectedRevision": {
        "parameter": "revision"
      },
      "objectTypes": [
        "CommunicationIntake",
        "Evidence",
        "Decision",
        "Organization",
        "Opportunity",
        "WorkItem",
        "SalesCollateralRequest",
        "ScheduleEvent"
      ],
      "linkTypes": [
        "CommunicationIntakeOrganization",
        "CommunicationIntakeOpportunity",
        "CommunicationIntakeEvidence",
        "EvidenceOrganization",
        "EvidenceOpportunity",
        "EvidenceSalesOwner",
        "WorkItemProject",
        "WorkItemOwnerPerson",
        "SalesCollateralRequestOwner",
        "SalesCollateralRequestOrganization",
        "SalesCollateralRequestOpportunity",
        "SalesCollateralRequestIntake",
        "ScheduleEventOwner",
        "ScheduleEventOrganization",
        "ScheduleEventOpportunity",
        "ScheduleEventIntake"
      ]
    }
  ],
  "result": {
    "type": "OntologyScenario",
    "id": {
      "parameter": "scenarioId"
    }
  }
};

// Custom ProcessLog definition for OutreachThread.replyState preserving the
// canonical v0.4.0+ apiName OutreachThreadStateLog used by live Machinery rules.
export const outreachThreadStateLogObjectType = {
  "apiName": "OutreachThreadStateLog",
  "displayName": "外联跟进线程 process log",
  "description": "Committed changes to OutreachThread.replyState; proposed Scenario edits are excluded",
  "primaryKey": "id",
  "titleProperty": "name",
  "properties": {
    "id": {
      "description": "Process log id",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "name": {
      "description": "Process log name",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "processId": {
      "description": "Process log processId",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "property": {
      "description": "Process log property",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "oldState": {
      "description": "Process log oldState",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "newState": {
      "description": "Process log newState",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "timestamp": {
      "description": "Process log timestamp",
      "schema": {
        "type": "string",
        "format": "date-time"
      },
      "required": true
    },
    "recordedAt": {
      "description": "Process log recordedAt",
      "schema": {
        "type": "string",
        "format": "date-time"
      },
      "required": true
    },
    "sequence": {
      "description": "Process log sequence",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "action": {
      "description": "Process log action",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "requestId": {
      "description": "Process log requestId",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "taskId": {
      "description": "Process log taskId",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "source": {
      "description": "Process log source",
      "schema": {
        "type": [
          "string",
          "null"
        ]
      },
      "required": true
    },
    "actor": {
      "description": "Process log actor",
      "schema": {
        "type": "string"
      },
      "required": true
    },
    "release": {
      "description": "Process log release",
      "schema": {
        "type": "string"
      },
      "required": true
    }
  },
  "typeClasses": [
    {
      "kind": "machinery-log",
      "name": "OutreachThread"
    },
    {
      "kind": "machinery-property",
      "name": "replyState"
    }
  ],
  "interfaces": {
    "ProcessLog": {
      "properties": {
        "id": "id",
        "name": "name",
        "processId": "processId",
        "property": "property",
        "oldState": "oldState",
        "newState": "newState",
        "timestamp": "timestamp",
        "recordedAt": "recordedAt",
        "sequence": "sequence",
        "action": "action",
        "requestId": "requestId",
        "taskId": "taskId",
        "source": "source",
        "actor": "actor",
        "release": "release"
      },
      "links": {},
      "actions": {}
    }
  }
};

export const outreachThreadStateLogLinkType = {
  "apiName": "OutreachThreadStateLogProcess",
  "description": "State changes of OutreachThread.replyState",
  "from": {
    "type": "OutreachThreadStateLog",
    "name": "process",
    "cardinality": "one"
  },
  "to": {
    "type": "OutreachThread",
    "name": "replyStateLogs",
    "cardinality": "many"
  }
};

export const foundationFunctionTypes = [
  {
    "apiName": "ListPendingDecisions",
    "description": "经营首页问题 1：批量查询待决定事项列表（按规范链接派生决策人名称与项目引用）",
    "parameters": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "count": {
          "type": "integer",
          "minimum": 0
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "ref": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "Decision"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "question": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "deciderName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "deciderPersonRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Person"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "affectedScope": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "status": {
                "type": "string",
                "enum": [
                  "pending",
                  "decided",
                  "superseded"
                ]
              },
              "dueAt": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "projectId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "projectRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Project"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "revision": {
                "type": "integer",
                "minimum": 1
              }
            },
            "required": [
              "id",
              "ref",
              "name",
              "question",
              "deciderName",
              "deciderPersonRef",
              "affectedScope",
              "status",
              "dueAt",
              "projectId",
              "projectRef",
              "revision"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "count",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    }
  },
  {
    "apiName": "ListPendingAcceptances",
    "description": "经营首页问题 4：批量查询已提交内部验证、等待正式验收的当前交付版本",
    "parameters": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "count": {
          "type": "integer",
          "minimum": 0
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "commitmentId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "commitmentRef": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "Commitment"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "commitmentName": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "projectId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "projectRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Project"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "recipientName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "recipientOrgRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "primaryOwnerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "ownerPersonRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Person"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "deliveryId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "deliveryRef": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "DeliverableVersion"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "deliveryName": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "version": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "artifactRef": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "verificationSourceRef": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "verificationOccurredAt": {
                "type": [
                  "string",
                  "null"
                ]
              }
            },
            "required": [
              "commitmentId",
              "commitmentRef",
              "commitmentName",
              "projectId",
              "projectRef",
              "recipientName",
              "recipientOrgRef",
              "primaryOwnerName",
              "ownerPersonRef",
              "deliveryId",
              "deliveryRef",
              "deliveryName",
              "version",
              "artifactRef",
              "verificationSourceRef",
              "verificationOccurredAt"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "count",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    }
  },
  {
    "apiName": "ListOwnedProductsAndAssets",
    "description": "经营首页问题 5：批量查询公司自有产品目标与公司资产台账清单",
    "parameters": {
      "type": "object",
      "properties": {
        "assetKind": {
          "type": "string",
          "enum": [
            "website",
            "engine",
            "connector",
            "template",
            "ontology_pack",
            "methodology",
            "tool",
            "sales_collateral",
            "pitch_deck_template"
          ]
        },
        "reuseScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "client_reusable",
            "open_source",
            "project_bound"
          ]
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "ownedProducts": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "ref": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "Project"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "objective": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "businessOwnerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "businessOwnerOrgRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "primaryOwnerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "primaryOwnerPersonRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Person"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "commissionerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "commissionerOrgRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "executorName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "executorOrgRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "deliveryStage": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "deploymentStage": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "assetCount": {
                "type": "integer",
                "minimum": 0
              }
            },
            "required": [
              "id",
              "ref",
              "name",
              "objective",
              "businessOwnerName",
              "businessOwnerOrgRef",
              "primaryOwnerName",
              "primaryOwnerPersonRef",
              "commissionerName",
              "commissionerOrgRef",
              "executorName",
              "executorOrgRef",
              "deliveryStage",
              "deploymentStage",
              "assetCount"
            ],
            "additionalProperties": false
          }
        },
        "assets": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "ref": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "Asset"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "assetKind": {
                "type": "string",
                "enum": [
                  "website",
                  "engine",
                  "connector",
                  "template",
                  "ontology_pack",
                  "methodology",
                  "tool",
                  "sales_collateral",
                  "pitch_deck_template"
                ]
              },
              "version": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "ownerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "ownerOrgRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "maintainerName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "maintainerPersonRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Person"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "reuseScope": {
                "type": "string",
                "enum": [
                  "company_internal",
                  "client_reusable",
                  "open_source",
                  "project_bound"
                ]
              },
              "status": {
                "type": "string",
                "enum": [
                  "active",
                  "beta",
                  "deprecated",
                  "archived"
                ]
              },
              "canonicalRef": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "projectId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "projectRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Project"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "id",
              "ref",
              "name",
              "assetKind",
              "version",
              "ownerName",
              "ownerOrgRef",
              "maintainerName",
              "maintainerPersonRef",
              "reuseScope",
              "status",
              "canonicalRef",
              "projectId",
              "projectRef"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "ownedProducts",
        "assets"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    }
  },
  {
    "apiName": "GetExecutiveOverview",
    "description": "标准经营首页聚合视图（始终排除 executive_only 摘要与 client_confidential 项目及其关联项）",
    "parameters": {
      "type": "object",
      "properties": {
        "referenceTime": {
          "type": "string",
          "format": "date-time"
        },
        "withinDays": {
          "type": "integer",
          "minimum": 1,
          "maximum": 365
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "generatedAt": {
          "type": "string",
          "format": "date-time"
        },
        "disclosureContext": {
          "type": "string",
          "enum": [
            "standard",
            "restricted_included"
          ]
        },
        "pendingDecisions": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Decision"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "question": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "deciderName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "deciderPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "affectedScope": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "pending",
                      "decided",
                      "superseded"
                    ]
                  },
                  "dueAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "revision": {
                    "type": "integer",
                    "minimum": 1
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "question",
                  "deciderName",
                  "deciderPersonRef",
                  "affectedScope",
                  "status",
                  "dueAt",
                  "projectId",
                  "projectRef",
                  "revision"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "items"
          ],
          "additionalProperties": false
        },
        "attentionCommitments": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "blockedCount": {
              "type": "integer",
              "minimum": 0
            },
            "dueSoonCount": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Commitment"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "recipientName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "recipientOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "state": {
                    "type": "string",
                    "enum": [
                      "open",
                      "in_review",
                      "needs_changes",
                      "fulfilled"
                    ]
                  },
                  "dueCondition": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "dueAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "isBlocked": {
                    "type": "boolean"
                  },
                  "isDueSoon": {
                    "type": "boolean"
                  },
                  "activeBlockers": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 200
                        },
                        "ref": {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "enum": [
                                "Dependency"
                              ]
                            },
                            "id": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 200
                            }
                          },
                          "required": [
                            "type",
                            "id"
                          ],
                          "additionalProperties": false
                        },
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 2000
                        },
                        "kind": {
                          "type": "string",
                          "enum": [
                            "blocks",
                            "requires_input",
                            "depends_on",
                            "external_wait"
                          ]
                        },
                        "reason": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 2000
                        },
                        "blockerOwnerName": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "blockerOwnerPersonRef": {
                          "anyOf": [
                            {
                              "type": "object",
                              "properties": {
                                "type": {
                                  "type": "string",
                                  "enum": [
                                    "Person"
                                  ]
                                },
                                "id": {
                                  "type": "string",
                                  "minLength": 1,
                                  "maxLength": 200
                                }
                              },
                              "required": [
                                "type",
                                "id"
                              ],
                              "additionalProperties": false
                            },
                            {
                              "type": "null"
                            }
                          ]
                        }
                      },
                      "required": [
                        "id",
                        "ref",
                        "name",
                        "kind",
                        "reason",
                        "blockerOwnerName",
                        "blockerOwnerPersonRef"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "projectId",
                  "projectRef",
                  "recipientName",
                  "recipientOrgRef",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "state",
                  "dueCondition",
                  "dueAt",
                  "isBlocked",
                  "isDueSoon",
                  "activeBlockers"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "blockedCount",
            "dueSoonCount",
            "items"
          ],
          "additionalProperties": false
        },
        "activeOpportunities": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "totalsByCurrency": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "currency": {
                    "type": "string",
                    "enum": [
                      "USD",
                      "CNY",
                      "HKD",
                      "SGD",
                      "EUR",
                      "GBP",
                      "JPY",
                      "ZAR",
                      "AUD",
                      "CAD",
                      "CHF",
                      "INR",
                      "KRW",
                      "TWD",
                      "UNSPECIFIED"
                    ]
                  },
                  "totalAmount": {
                    "type": "number",
                    "minimum": 0
                  }
                },
                "required": [
                  "currency",
                  "totalAmount"
                ],
                "additionalProperties": false
              }
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Opportunity"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "stage": {
                    "type": "string",
                    "enum": [
                      "research",
                      "lead",
                      "qualified",
                      "proposal",
                      "negotiation",
                      "won",
                      "lost"
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "organizationId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "organizationRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "organizationName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "primaryContactRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryContactName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "referredByPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "referredByPersonName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "pipelineTrack": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "opportunityType": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "amount": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "currency": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "pricingStatus": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "winRate": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "nextAction": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "nextActionDue": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceSystem": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "stage",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "organizationId",
                  "organizationRef",
                  "organizationName",
                  "primaryContactRef",
                  "primaryContactName",
                  "opportunityType",
                  "amount",
                  "currency",
                  "pricingStatus",
                  "winRate",
                  "nextAction",
                  "nextActionDue",
                  "sourceSystem",
                  "sourceId"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "totalsByCurrency",
            "items"
          ],
          "additionalProperties": false
        },
        "pendingAcceptances": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "commitmentId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "commitmentRef": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Commitment"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "commitmentName": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "recipientName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "recipientOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "deliveryId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "deliveryRef": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "DeliverableVersion"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "deliveryName": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "version": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
                  },
                  "artifactRef": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "verificationSourceRef": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "verificationOccurredAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "commitmentId",
                  "commitmentRef",
                  "commitmentName",
                  "projectId",
                  "projectRef",
                  "recipientName",
                  "recipientOrgRef",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "deliveryId",
                  "deliveryRef",
                  "deliveryName",
                  "version",
                  "artifactRef",
                  "verificationSourceRef",
                  "verificationOccurredAt"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "items"
          ],
          "additionalProperties": false
        },
        "ownedProductsAndAssets": {
          "type": "object",
          "properties": {
            "ownedProducts": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Project"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "objective": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "businessOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "businessOwnerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "primaryOwnerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "commissionerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "commissionerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "executorName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "executorOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "deliveryStage": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "deploymentStage": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "assetCount": {
                    "type": "integer",
                    "minimum": 0
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "objective",
                  "businessOwnerName",
                  "businessOwnerOrgRef",
                  "primaryOwnerName",
                  "primaryOwnerPersonRef",
                  "commissionerName",
                  "commissionerOrgRef",
                  "executorName",
                  "executorOrgRef",
                  "deliveryStage",
                  "deploymentStage",
                  "assetCount"
                ],
                "additionalProperties": false
              }
            },
            "assets": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Asset"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "assetKind": {
                    "type": "string",
                    "enum": [
                      "website",
                      "engine",
                      "connector",
                      "template",
                      "ontology_pack",
                      "methodology",
                      "tool",
                      "sales_collateral",
                      "pitch_deck_template"
                    ]
                  },
                  "version": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
                  },
                  "ownerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "maintainerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "maintainerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "reuseScope": {
                    "type": "string",
                    "enum": [
                      "company_internal",
                      "client_reusable",
                      "open_source",
                      "project_bound"
                    ]
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "active",
                      "beta",
                      "deprecated",
                      "archived"
                    ]
                  },
                  "canonicalRef": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "assetKind",
                  "version",
                  "ownerName",
                  "ownerOrgRef",
                  "maintainerName",
                  "maintainerPersonRef",
                  "reuseScope",
                  "status",
                  "canonicalRef",
                  "projectId",
                  "projectRef"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "ownedProducts",
            "assets"
          ],
          "additionalProperties": false
        },
        "activeProjectSummariesCount": {
          "type": "integer",
          "minimum": 0
        },
        "pendingCommercialMilestonesCount": {
          "type": "integer",
          "minimum": 0
        }
      },
      "required": [
        "generatedAt",
        "disclosureContext",
        "pendingDecisions",
        "attentionCommitments",
        "activeOpportunities",
        "pendingAcceptances",
        "ownedProductsAndAssets",
        "activeProjectSummariesCount",
        "pendingCommercialMilestonesCount"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    }
  },
  {
    "apiName": "GetExecutiveOverviewIncludingRestricted",
    "description": "全量经营首页聚合视图（含 executive_only 摘要与 client_confidential 项目；仅通过 Foundry 授权与网关白名单授予操作者）",
    "parameters": {
      "type": "object",
      "properties": {
        "referenceTime": {
          "type": "string",
          "format": "date-time"
        },
        "withinDays": {
          "type": "integer",
          "minimum": 1,
          "maximum": 365
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "generatedAt": {
          "type": "string",
          "format": "date-time"
        },
        "disclosureContext": {
          "type": "string",
          "enum": [
            "standard",
            "restricted_included"
          ]
        },
        "pendingDecisions": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Decision"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "question": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "deciderName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "deciderPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "affectedScope": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "pending",
                      "decided",
                      "superseded"
                    ]
                  },
                  "dueAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "revision": {
                    "type": "integer",
                    "minimum": 1
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "question",
                  "deciderName",
                  "deciderPersonRef",
                  "affectedScope",
                  "status",
                  "dueAt",
                  "projectId",
                  "projectRef",
                  "revision"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "items"
          ],
          "additionalProperties": false
        },
        "attentionCommitments": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "blockedCount": {
              "type": "integer",
              "minimum": 0
            },
            "dueSoonCount": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Commitment"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "recipientName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "recipientOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "state": {
                    "type": "string",
                    "enum": [
                      "open",
                      "in_review",
                      "needs_changes",
                      "fulfilled"
                    ]
                  },
                  "dueCondition": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "dueAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "isBlocked": {
                    "type": "boolean"
                  },
                  "isDueSoon": {
                    "type": "boolean"
                  },
                  "activeBlockers": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 200
                        },
                        "ref": {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "enum": [
                                "Dependency"
                              ]
                            },
                            "id": {
                              "type": "string",
                              "minLength": 1,
                              "maxLength": 200
                            }
                          },
                          "required": [
                            "type",
                            "id"
                          ],
                          "additionalProperties": false
                        },
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 2000
                        },
                        "kind": {
                          "type": "string",
                          "enum": [
                            "blocks",
                            "requires_input",
                            "depends_on",
                            "external_wait"
                          ]
                        },
                        "reason": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 2000
                        },
                        "blockerOwnerName": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "blockerOwnerPersonRef": {
                          "anyOf": [
                            {
                              "type": "object",
                              "properties": {
                                "type": {
                                  "type": "string",
                                  "enum": [
                                    "Person"
                                  ]
                                },
                                "id": {
                                  "type": "string",
                                  "minLength": 1,
                                  "maxLength": 200
                                }
                              },
                              "required": [
                                "type",
                                "id"
                              ],
                              "additionalProperties": false
                            },
                            {
                              "type": "null"
                            }
                          ]
                        }
                      },
                      "required": [
                        "id",
                        "ref",
                        "name",
                        "kind",
                        "reason",
                        "blockerOwnerName",
                        "blockerOwnerPersonRef"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "projectId",
                  "projectRef",
                  "recipientName",
                  "recipientOrgRef",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "state",
                  "dueCondition",
                  "dueAt",
                  "isBlocked",
                  "isDueSoon",
                  "activeBlockers"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "blockedCount",
            "dueSoonCount",
            "items"
          ],
          "additionalProperties": false
        },
        "activeOpportunities": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "totalsByCurrency": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "currency": {
                    "type": "string",
                    "enum": [
                      "USD",
                      "CNY",
                      "HKD",
                      "SGD",
                      "EUR",
                      "GBP",
                      "JPY",
                      "ZAR",
                      "AUD",
                      "CAD",
                      "CHF",
                      "INR",
                      "KRW",
                      "TWD",
                      "UNSPECIFIED"
                    ]
                  },
                  "totalAmount": {
                    "type": "number",
                    "minimum": 0
                  }
                },
                "required": [
                  "currency",
                  "totalAmount"
                ],
                "additionalProperties": false
              }
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Opportunity"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "stage": {
                    "type": "string",
                    "enum": [
                      "research",
                      "lead",
                      "qualified",
                      "proposal",
                      "negotiation",
                      "won",
                      "lost"
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "organizationId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "organizationRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "organizationName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "primaryContactRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryContactName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "referredByPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "referredByPersonName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "pipelineTrack": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "opportunityType": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "amount": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "currency": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "pricingStatus": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "winRate": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "nextAction": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "nextActionDue": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceSystem": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "stage",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "organizationId",
                  "organizationRef",
                  "organizationName",
                  "primaryContactRef",
                  "primaryContactName",
                  "opportunityType",
                  "amount",
                  "currency",
                  "pricingStatus",
                  "winRate",
                  "nextAction",
                  "nextActionDue",
                  "sourceSystem",
                  "sourceId"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "totalsByCurrency",
            "items"
          ],
          "additionalProperties": false
        },
        "pendingAcceptances": {
          "type": "object",
          "properties": {
            "count": {
              "type": "integer",
              "minimum": 0
            },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "commitmentId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "commitmentRef": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Commitment"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "commitmentName": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "recipientName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "recipientOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "deliveryId": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "deliveryRef": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "DeliverableVersion"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "deliveryName": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "version": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
                  },
                  "artifactRef": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "verificationSourceRef": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "verificationOccurredAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "commitmentId",
                  "commitmentRef",
                  "commitmentName",
                  "projectId",
                  "projectRef",
                  "recipientName",
                  "recipientOrgRef",
                  "primaryOwnerName",
                  "ownerPersonRef",
                  "deliveryId",
                  "deliveryRef",
                  "deliveryName",
                  "version",
                  "artifactRef",
                  "verificationSourceRef",
                  "verificationOccurredAt"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "count",
            "items"
          ],
          "additionalProperties": false
        },
        "ownedProductsAndAssets": {
          "type": "object",
          "properties": {
            "ownedProducts": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Project"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "objective": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "businessOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "businessOwnerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "primaryOwnerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "primaryOwnerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "commissionerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "commissionerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "executorName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "executorOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "deliveryStage": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "deploymentStage": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "assetCount": {
                    "type": "integer",
                    "minimum": 0
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "objective",
                  "businessOwnerName",
                  "businessOwnerOrgRef",
                  "primaryOwnerName",
                  "primaryOwnerPersonRef",
                  "commissionerName",
                  "commissionerOrgRef",
                  "executorName",
                  "executorOrgRef",
                  "deliveryStage",
                  "deploymentStage",
                  "assetCount"
                ],
                "additionalProperties": false
              }
            },
            "assets": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  },
                  "ref": {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Asset"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  "name": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2000
                  },
                  "assetKind": {
                    "type": "string",
                    "enum": [
                      "website",
                      "engine",
                      "connector",
                      "template",
                      "ontology_pack",
                      "methodology",
                      "tool",
                      "sales_collateral",
                      "pitch_deck_template"
                    ]
                  },
                  "version": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 80,
                    "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
                  },
                  "ownerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "ownerOrgRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Organization"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "maintainerName": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "maintainerPersonRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Person"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "reuseScope": {
                    "type": "string",
                    "enum": [
                      "company_internal",
                      "client_reusable",
                      "open_source",
                      "project_bound"
                    ]
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "active",
                      "beta",
                      "deprecated",
                      "archived"
                    ]
                  },
                  "canonicalRef": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "projectRef": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "type": {
                            "type": "string",
                            "enum": [
                              "Project"
                            ]
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": 200
                          }
                        },
                        "required": [
                          "type",
                          "id"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  }
                },
                "required": [
                  "id",
                  "ref",
                  "name",
                  "assetKind",
                  "version",
                  "ownerName",
                  "ownerOrgRef",
                  "maintainerName",
                  "maintainerPersonRef",
                  "reuseScope",
                  "status",
                  "canonicalRef",
                  "projectId",
                  "projectRef"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "ownedProducts",
            "assets"
          ],
          "additionalProperties": false
        },
        "activeProjectSummariesCount": {
          "type": "integer",
          "minimum": 0
        },
        "pendingCommercialMilestonesCount": {
          "type": "integer",
          "minimum": 0
        }
      },
      "required": [
        "generatedAt",
        "disclosureContext",
        "pendingDecisions",
        "attentionCommitments",
        "activeOpportunities",
        "pendingAcceptances",
        "ownedProductsAndAssets",
        "activeProjectSummariesCount",
        "pendingCommercialMilestonesCount"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      },
      {
        "kind": "security",
        "name": "operator-restricted-view"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    }
  },
  {
    "apiName": "ListPendingCommunicationIntakes",
    "description": "按分诊状态与渠道批量查询跨渠道沟通线索摄入单及关联组织/商机/派生证据/升级待决事项",
    "parameters": {
      "type": "object",
      "properties": {
        "triageState": {
          "type": "string",
          "enum": [
            "ingested",
            "signal_submitted",
            "decision_escalated",
            "archived_noise"
          ]
        },
        "channel": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail"
          ]
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "totalCount": {
          "type": "integer",
          "minimum": 0
        },
        "ingestedCount": {
          "type": "integer",
          "minimum": 0
        },
        "signalSubmittedCount": {
          "type": "integer",
          "minimum": 0
        },
        "decisionEscalatedCount": {
          "type": "integer",
          "minimum": 0
        },
        "archivedNoiseCount": {
          "type": "integer",
          "minimum": 0
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "ref": {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "enum": [
                      "CommunicationIntake"
                    ]
                  },
                  "id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200
                  }
                },
                "required": [
                  "type",
                  "id"
                ],
                "additionalProperties": false
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "channel": {
                "type": "string",
                "enum": [
                  "wechat",
                  "feishu_im",
                  "feishu_mail",
                  "gmail"
                ]
              },
              "triageState": {
                "type": "string",
                "enum": [
                  "ingested",
                  "signal_submitted",
                  "decision_escalated",
                  "archived_noise"
                ]
              },
              "relationshipClass": {
                "type": "string",
                "enum": [
                  "existing_client",
                  "lead",
                  "vendor_partner",
                  "delivery_issue",
                  "ads",
                  "personal",
                  "service",
                  "internal",
                  "ambiguous",
                  "unknown"
                ]
              },
              "sellerSide": {
                "type": "boolean"
              },
              "actionableSales": {
                "type": "boolean"
              },
              "confidence": {
                "type": "number",
                "minimum": 0,
                "maximum": 100
              },
              "projectKey": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "peerLabel": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "peerFingerprint": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "topicSummary": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "classifierMode": {
                "type": "string",
                "enum": [
                  "deterministic_rule",
                  "override_rule",
                  "jev_structured",
                  "manual"
                ]
              },
              "occurredAt": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "proposedNextAction": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "triageReason": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "triageOutcome": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "aipConsultationStatus": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "aipRecommendedDisposition": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "aipConsultationSummary": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "aipConfidence": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "aipModel": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "matchedOrganizationId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "matchedOrganizationRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Organization"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "matchedOrganizationName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "matchedOpportunityId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "matchedOpportunityRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Opportunity"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "matchedOpportunityName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "emittedEvidenceId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "emittedEvidenceRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Evidence"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "escalatedDecisionId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "escalatedDecisionRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "Decision"
                        ]
                      },
                      "id": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200
                      }
                    },
                    "required": [
                      "type",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "revision": {
                "type": "integer",
                "minimum": 1
              }
            },
            "required": [
              "id",
              "ref",
              "name",
              "channel",
              "triageState",
              "relationshipClass",
              "sellerSide",
              "actionableSales",
              "confidence",
              "projectKey",
              "peerLabel",
              "peerFingerprint",
              "topicSummary",
              "classifierMode",
              "occurredAt",
              "proposedNextAction",
              "triageReason",
              "triageOutcome",
              "aipConsultationStatus",
              "aipRecommendedDisposition",
              "aipConsultationSummary",
              "aipConfidence",
              "aipModel",
              "matchedOrganizationId",
              "matchedOrganizationRef",
              "matchedOrganizationName",
              "matchedOpportunityId",
              "matchedOpportunityRef",
              "matchedOpportunityName",
              "emittedEvidenceId",
              "emittedEvidenceRef",
              "escalatedDecisionId",
              "escalatedDecisionRef",
              "revision"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "totalCount",
        "ingestedCount",
        "signalSubmittedCount",
        "decisionEscalatedCount",
        "archivedNoiseCount",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "executive-query"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "executive"
    },
    "edits": false
  },
  {
    "apiName": "embedTextLocal",
    "description": "本地双语（中英）语义向量嵌入函数（256 维，零外部出境，支持受保护客户数据与 SemanticSearch 增量索引）",
    "parameters": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "array",
      "items": {
        "type": "number"
      },
      "minItems": 256,
      "maxItems": 256
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "semantic-embedding"
      }
    ],
    "renderHints": {
      "category": "query"
    },
    "version": "1.0.0"
  },
  {
    "apiName": "NormalizePipelineRow",
    "description": "D1 Pipeline 确定性行清洗与类型归整函数：将 CSV 空单元格转为 undefined、解析数组/布尔/数值字段以适配 Ontology 强校验",
    "parameters": {
      "type": "object",
      "additionalProperties": true
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "pipeline-transform"
      }
    ],
    "renderHints": {
      "category": "ingestion"
    }
  },
  {
    "apiName": "CanApplyFeishuTaskCompletion",
    "description": "只读验证已绑定原飞书待办的完成状态",
    "parameters": {
      "type": "object",
      "properties": {
        "workItem": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "WorkItem"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "taskGuid": {
          "type": "string",
          "pattern": "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
        }
      },
      "required": [
        "workItem",
        "expectedRevision",
        "taskGuid"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "boolean"
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "submission-guard"
      }
    ],
    "renderHints": {
      "category": "guard"
    }
  },
  {
    "apiName": "CanReconcileFeishuTaskCompletionSignal",
    "description": "校验原飞书待办当前状态与唯一绑定",
    "parameters": {
      "type": "object",
      "properties": {
        "signal": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "FeishuTaskCompletionSignal"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "signal"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "boolean"
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "submission-guard"
      }
    ],
    "renderHints": {
      "category": "guard"
    }
  },
  {
    "apiName": "embedTextExternal",
    "description": "外部 OpenAI 兼容向量嵌入函数（text-embedding-v4，1024 维，当前由阿里云百炼北京提供）。只用于未受保护的文本；机密或带隔离区的字段由引擎强制只能使用 embedTextLocal。更换模型或维度需要发布新的函数版本并重建语义索引。",
    "parameters": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "array",
      "items": {
        "type": "number"
      },
      "minItems": 1024,
      "maxItems": 1024
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "semantic-embedding"
      }
    ],
    "renderHints": {
      "category": "query"
    },
    "version": "1.0.0"
  }
];
