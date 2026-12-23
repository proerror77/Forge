// ===========================================================================
// MDNCompany v0.7.2 — Execution, Decisions, Commercial & Signals Module
// ObjectTypes: WorkItem, Dependency, Decision, ScheduleEvent,
//              ExternalDispatch, CommercialMilestone, Asset,
//              FeishuTaskCompletionSignal
// ===========================================================================

export const executionObjectTypes = [
  {
    "apiName": "WorkItem",
    "displayName": "工作项",
    "description": "为兑现承诺或推进项目安排的具体执行事项",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "status": {
        "description": "工作项状态",
        "schema": {
          "type": "string",
          "enum": [
            "todo",
            "in_progress",
            "blocked",
            "done",
            "cancelled"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "execution"
        }
      },
      "progressRatio": {
        "description": "完成进度比例（0-1）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "required": false,
        "format": {
          "kind": "percent",
          "locale": "zh-CN",
          "minimumFractionDigits": 0,
          "maximumFractionDigits": 1
        },
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "percentage"
          },
          {
            "kind": "metric",
            "name": "completion-ratio"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "execution"
        }
      },
      "description": {
        "description": "工作内容说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "execution"
        }
      },
      "dueCondition": {
        "description": "日期或触发条件",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "schedule"
        }
      },
      "dueAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "dueAt"
      },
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
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "group": "execution",
      "icon": "check-square"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "ownerPerson"
        },
        "actions": {}
      },
      "Blockable": {
        "properties": {
          "id": "id",
          "name": "name"
        },
        "links": {
          "blockingDependencies": "blockingDependencies"
        },
        "actions": {
          "recordBlocker": {
            "action": "RecordDependency",
            "parameters": {
              "id": "id",
              "name": "name",
              "kind": "kind",
              "target": "blockedTarget",
              "reason": "reason",
              "project": "project",
              "blockerOwnerPerson": "blockerOwnerPerson",
              "sourceSystem": "sourceSystem",
              "sourceId": "sourceId",
              "sourceVersion": "sourceVersion",
              "occurredAt": "occurredAt",
              "confirmationState": "confirmationState"
            }
          }
        }
      }
    }
  },
  {
    "apiName": "Dependency",
    "displayName": "依赖与阻塞",
    "description": "影响承诺、工作项、项目或商业节点推进的前置依赖与阻塞关系（通过唯一显式链接指向 Blockable 对象）",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "kind": {
        "description": "依赖类型",
        "schema": {
          "type": "string",
          "enum": [
            "blocks",
            "requires_input",
            "depends_on",
            "external_wait"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "execution"
        }
      },
      "status": {
        "description": "依赖状态",
        "schema": {
          "type": "string",
          "enum": [
            "active",
            "resolved",
            "waived"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "execution"
        }
      },
      "reason": {
        "description": "阻塞或依赖原因",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "execution"
        }
      },
      "resolvedAt": {
        "description": "解除时间",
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
            "name": "timestamp"
          }
        ],
        "renderHints": {
          "group": "schedule"
        }
      },
      "resolutionNote": {
        "description": "解除说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "execution"
        }
      },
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
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "execution-gate"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "execution",
      "icon": "alert-triangle"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "blockerOwnerPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "Decision",
    "displayName": "决定事项",
    "description": "需要明确决策人、影响范围与依据的经营或交付决定",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "question": {
        "description": "待决问题",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "governance"
        }
      },
      "status": {
        "description": "决定状态",
        "schema": {
          "type": "string",
          "enum": [
            "pending",
            "decided",
            "superseded"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "governance"
        }
      },
      "affectedScope": {
        "description": "影响范围",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "governance"
        }
      },
      "optionsSummary": {
        "description": "候选方案摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "governance"
        }
      },
      "decisionOutcome": {
        "description": "最终决定（被替代时永久保留原定案结论）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "governance"
        }
      },
      "rationale": {
        "description": "决策依据（被替代时永久保留原定案依据）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "governance"
        }
      },
      "dueAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "dueAt"
      },
      "decidedAt": {
        "description": "作出决定时间（被替代时永久保留）",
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
            "name": "timestamp"
          }
        ],
        "renderHints": {
          "group": "governance"
        }
      },
      "decidedBy": {
        "description": "登记决定身份（被替代时永久保留）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "audit",
            "name": "actor-client-id"
          }
        ],
        "renderHints": {
          "group": "governance"
        }
      },
      "supersededAt": {
        "description": "被替代时间",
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
            "name": "timestamp"
          }
        ],
        "renderHints": {
          "group": "governance"
        }
      },
      "supersededByActor": {
        "description": "执行替代操作的身份",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "audit",
            "name": "actor-client-id"
          }
        ],
        "renderHints": {
          "group": "governance"
        }
      },
      "supersededReason": {
        "description": "替代原因说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "governance"
        }
      },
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
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "lifecycle",
        "name": "machinery-managed"
      },
      {
        "kind": "governance",
        "name": "hitl-gated"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "governance",
      "icon": "scale"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "deciderPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "Asset",
    "displayName": "公司资产",
    "description": "公司拥有或获准维护复用的网站、引擎、连接器、模板与方法论资产",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "assetKind": {
        "description": "资产类别",
        "schema": {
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
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "assets"
        }
      },
      "version": {
        "description": "资产版本",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "assets"
        }
      },
      "reuseScope": {
        "description": "复用范围",
        "schema": {
          "type": "string",
          "enum": [
            "company_internal",
            "client_reusable",
            "open_source",
            "project_bound"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "governance"
        }
      },
      "status": {
        "description": "资产状态",
        "schema": {
          "type": "string",
          "enum": [
            "active",
            "beta",
            "deprecated",
            "archived"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "assets"
        }
      },
      "canonicalRef": {
        "description": "规范定位或网址引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "assets"
        }
      },
      "description": {
        "description": "资产说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "summary"
        }
      },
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
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "group": "assets",
      "icon": "layers"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "maintainerPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "CommercialMilestone",
    "displayName": "商业节点",
    "description": "衔接合同或 SOW 条款、付款触发条件、承诺与收款状态的商业节点",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "contractRef": {
        "description": "合同或 SOW 引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "commercial"
        }
      },
      "triggerCondition": {
        "description": "付款触发条件",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "commercial"
        }
      },
      "status": {
        "description": "款项节点状态",
        "schema": {
          "type": "string",
          "enum": [
            "scheduled",
            "trigger_met",
            "invoiced",
            "paid",
            "disputed",
            "waived"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "commercial"
        }
      },
      "amount": {
        "description": "节点金额",
        "schema": {
          "type": "number",
          "minimum": 0
        },
        "required": false,
        "format": {
          "kind": "currency",
          "locale": "en-US",
          "currency": "USD",
          "minimumFractionDigits": 0,
          "maximumFractionDigits": 2
        },
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "currency-amount"
          },
          {
            "kind": "metric",
            "name": "monetary-value"
          },
          {
            "kind": "security",
            "name": "sensitive-property"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "commercial",
          "sensitive": true
        },
        "classification": {
          "sensitivity": "CONFIDENTIAL",
          "compartments": [
            "commercial_finance"
          ]
        }
      },
      "currency": {
        "description": "ISO 4217 币种",
        "schema": {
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
            "TWD"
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
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "commercial"
        }
      },
      "dueAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "dueAt"
      },
      "invoiceRef": {
        "description": "发票或账单引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "security",
            "name": "sensitive-property"
          }
        ],
        "renderHints": {
          "group": "commercial",
          "sensitive": true
        },
        "classification": {
          "sensitivity": "CONFIDENTIAL",
          "compartments": [
            "commercial_finance"
          ]
        }
      },
      "paymentEvidenceRef": {
        "description": "收款凭证引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "security",
            "name": "sensitive-property"
          }
        ],
        "renderHints": {
          "group": "commercial",
          "sensitive": true
        },
        "classification": {
          "sensitivity": "CONFIDENTIAL",
          "compartments": [
            "commercial_finance"
          ]
        }
      },
      "requiresAcceptedCommitment": {
        "description": "是否要求关联承诺已获正式验收",
        "schema": {
          "type": "boolean"
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "governance",
            "name": "cross-process-gate"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "governance"
        }
      },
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
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "lifecycle",
        "name": "machinery-managed"
      },
      {
        "kind": "security",
        "name": "property-redacted"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "commercial",
      "icon": "dollar-sign"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Blockable": {
        "properties": {
          "id": "id",
          "name": "name"
        },
        "links": {
          "blockingDependencies": "blockingDependencies"
        },
        "actions": {
          "recordBlocker": {
            "action": "RecordDependency",
            "parameters": {
              "id": "id",
              "name": "name",
              "kind": "kind",
              "target": "blockedTarget",
              "reason": "reason",
              "project": "project",
              "blockerOwnerPerson": "blockerOwnerPerson",
              "sourceSystem": "sourceSystem",
              "sourceId": "sourceId",
              "sourceVersion": "sourceVersion",
              "occurredAt": "occurredAt",
              "confirmationState": "confirmationState"
            }
          }
        }
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "ownerPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "ScheduleEvent",
    "displayName": "公司行程",
    "description": "公司业务排期与对外/内部行程（严格仅限公司业务行程，私人行程物理隔离不得入账）",
    "primaryKey": "id",
    "titleProperty": "name",
    "properties": {
      "relationshipReview": {
        "description": "来源匹配存在歧义时记录待确认原因及候选 ID。",
        "schema": { "type": "string", "maxLength": 8000 }
      },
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
      },
      "eventKind": {
        "description": "公司行程类型",
        "schema": {
          "type": "string",
          "enum": [
            "client_meeting",
            "sales_demo",
            "delivery_review",
            "partner_sync",
            "internal_meeting",
            "travel_business",
            "milestone_deadline"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "schedule"
        }
      },
      "status": {
        "description": "行程生命周期状态",
        "schema": {
          "type": "string",
          "enum": [
            "tentative",
            "confirmed",
            "synced",
            "completed",
            "cancelled"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "schedule"
        }
      },
      "startAt": {
        "description": "行程开始时间（ISO-8601）",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": true,
        "format": {
          "kind": "date",
          "locale": "zh-CN"
        },
        "typeClasses": [
          {
            "kind": "temporal",
            "name": "timestamp"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "schedule"
        }
      },
      "endAt": {
        "description": "行程结束时间（ISO-8601）",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": true,
        "format": {
          "kind": "date",
          "locale": "zh-CN"
        },
        "typeClasses": [
          {
            "kind": "temporal",
            "name": "timestamp"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "schedule"
        }
      },
      "location": {
        "description": "地点或会议室/线上会议说明（已脱敏）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "schedule"
        }
      },
      "agendaSummary": {
        "description": "脱敏议程摘要与关联业务说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "schedule"
        }
      },
      "sourceChannel": {
        "description": "行程来源渠道",
        "schema": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail",
            "sms",
            "phone_notif",
            "manual"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": false,
          "badge": true,
          "tone": "status",
          "group": "provenance"
        }
      },
      "externalCalendarProvider": {
        "description": "同步目标外部日历提供方",
        "schema": {
          "type": "string",
          "enum": [
            "feishu_primary",
            "google_primary"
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
          }
        ],
        "renderHints": {
          "prominent": false,
          "badge": true,
          "tone": "status",
          "group": "calendar"
        }
      },
      "externalCalendarId": {
        "description": "提供方日历命名空间，与 event ID 共同标识日程。",
        "schema": { "type": "string", "minLength": 1, "maxLength": 200 }
      },
      "externalCalendarEventId": {
        "description": "外部日历事件 ID（飞书 event_id）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "calendar"
        }
      },
      "calendarSyncState": {
        "description": "外部日历同步状态",
        "schema": {
          "type": "string",
          "enum": [
            "pending",
            "synced",
            "skipped",
            "failed"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "calendar"
        }
      },
      "dataScope": {
        "description": "数据披露范围",
        "schema": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": false,
          "badge": true,
          "tone": "status",
          "group": "security"
        }
      },
      "dedupeKey": {
        "description": "公司行程幂等去重稳定键",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "required": true,
        "renderHints": {
          "group": "provenance"
        }
      },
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
      },
      "ownerPersonId": {
        "description": "D1 Pipeline 摄入时携带的日程责任人 Person ID（默认 person-sonic）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "schedule"
        }
      },
      "matchedOrganizationId": {
        "description": "D1 Pipeline 摄入时匹配的客户组织 Organization ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "schedule"
        }
      },
      "matchedOpportunityId": {
        "description": "D1 Pipeline 摄入时匹配的商机 Opportunity ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "schedule"
        }
      }
    },
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "lifecycle",
        "name": "machinery-managed"
      },
      {
        "kind": "role",
        "name": "schedule"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "execution",
      "icon": "calendar"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "ownerPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "ExternalDispatch",
    "displayName": "外部系统受控动作单",
    "description": "飞书（日历/消息/邮件/任务/云文档/云盘）与 Google Workspace（Gmail/Calendar/Drive）的分级治理外部执行载体（Tier 1 本人自控动作经 action_effects 自动执行；Tier 2 对外发信/外邀/共享须人工批准后执行）",
    "primaryKey": "id",
    "titleProperty": "name",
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
      },
      "connector": {
        "description": "外部连接器类型",
        "schema": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "external"
        }
      },
      "operation": {
        "description": "外部动作操作类型",
        "schema": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "task_reopen",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share",
            "task_update"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "external"
        }
      },
      "governanceTier": {
        "description": "治理分级（tier1_auto / tier2_hitl）",
        "schema": {
          "type": "string",
          "enum": [
            "tier1_auto",
            "tier2_hitl"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "governance"
        }
      },
      "status": {
        "description": "外部执行生命周期状态",
        "schema": {
          "type": "string",
          "enum": [
            "draft",
            "pending_approval",
            "approved",
            "queued",
            "dispatched",
            "failed",
            "rejected",
            "cancelled"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "status",
          "group": "external"
        }
      },
      "targetSummary": {
        "description": "脱敏目标摘要（收件人/日历/文档标识）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "external"
        }
      },
      "payloadJson": {
        "description": "结构化外部动作载荷 JSON",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "required": true,
        "renderHints": {
          "group": "external"
        },
        "classification": {
          "sensitivity": "CONFIDENTIAL",
          "compartments": [
            "external_dispatch"
          ]
        }
      },
      "externalResourceId": {
        "description": "外部系统返回的资源或消息 ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "external"
        }
      },
      "approvalNote": {
        "description": "人工审批/驳回说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "governance"
        }
      },
      "dispatchReceipt": {
        "description": "外部执行回执摘要或失败诊断",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "external"
        }
      },
      "dataScope": {
        "description": "数据披露范围",
        "schema": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "hubble",
            "name": "status"
          },
          {
            "kind": "formatting",
            "name": "badge"
          }
        ],
        "renderHints": {
          "prominent": false,
          "badge": true,
          "tone": "status",
          "group": "security"
        }
      },
      "dedupeKey": {
        "description": "外部动作幂等去重稳定键",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "required": true,
        "renderHints": {
          "group": "provenance"
        }
      },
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
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "lifecycle",
        "name": "machinery-managed"
      },
      {
        "kind": "role",
        "name": "external-dispatch"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "execution",
      "icon": "send"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      },
      "Accountable": {
        "properties": {},
        "links": {
          "accountablePerson": "ownerPerson"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "FeishuTaskCompletionSignal",
    "displayName": "飞书待办完成信号",
    "description": "只保留已核验绑定的完成事件引用；不存飞书标题、人员或聊天内容",
    "primaryKey": "id",
    "titleProperty": "name",
    "renderHints": {
      "visibility": "hidden",
      "category": "operational-support",
      "group": "operational-support"
    },
    "properties": {
      "id": {
        "description": "Shared property",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true
      },
      "name": {
        "description": "Shared property",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true
      },
      "taskGuid": {
        "description": "Shared property",
        "schema": {
          "type": "string",
          "pattern": "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
        },
        "required": true
      },
      "workItemId": {
        "description": "Shared property",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true
      },
      "eventDigest": {
        "description": "Shared property",
        "schema": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "required": true
      }
    },
    "interfaces": {}
  },
  {
    "apiName": "OperationalTelemetryRecord",
    "displayName": "采集与运行态遥测审计记录",
    "description": "默认隐藏的运维审计记录：承载微信采集健康检查、数据缺口、补录与对账遥测，彻底与业务 Evidence 账本解耦；严禁写入消息正文或个人身份",
    "primaryKey": "id",
    "titleProperty": "name",
    "typeClasses": [
      { "kind": "domain", "name": "governance" },
      { "kind": "role", "name": "operational-telemetry" }
    ],
    "renderHints": {
      "visibility": "hidden",
      "category": "operational-support",
      "group": "operational-support"
    },
    "properties": {
      "id": { "description": "Shared property", "schema": {}, "required": true, "sharedProperty": "id" },
      "name": { "description": "Shared property", "schema": {}, "required": true, "sharedProperty": "name" },
      "telemetryKind": {
        "description": "遥测事件类别",
        "schema": {
          "type": "string",
          "enum": ["DataSourceHealth", "DataGap", "BackfillRun", "DataReconciliation", "PipelineHealth", "IntegrityAudit"]
        },
        "required": true
      },
      "channel": {
        "description": "所属采集通道或子系统",
        "schema": { "type": "string", "minLength": 1, "maxLength": 100 },
        "required": true
      },
      "sourceRef": {
        "description": "幂等事件定位路径",
        "schema": { "type": "string", "minLength": 1, "maxLength": 500 },
        "required": true
      },
      "metricsJson": {
        "description": "已脱敏的数值与枚举遥测指标 JSON",
        "schema": { "type": "string", "minLength": 2, "maxLength": 4000 },
        "required": true
      },
      "sourceSystem": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceSystem" },
      "sourceId": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceId" },
      "sourceVersion": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceVersion" },
      "occurredAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "occurredAt" },
      "recordedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "recordedAt" },
      "updatedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "updatedAt" },
      "confirmationState": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "confirmationState" }
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceSystem",
          "sourceId": "sourceId",
          "sourceVersion": "sourceVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      }
    }
  }
];

export const executionLinkTypes = [
  {
    "apiName": "WorkItemProject",
    "description": "工作项归属项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "WorkItem",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "workItems",
      "cardinality": "many"
    }
  },
  {
    "apiName": "WorkItemCommitment",
    "description": "工作项服务于指定承诺",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "WorkItem",
      "name": "commitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "workItems",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyProject",
    "description": "依赖归属项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "Dependency",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "dependencies",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyBlockedCommitment",
    "description": "依赖阻塞指定承诺",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "execution-gate"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "blocker"
    },
    "from": {
      "type": "Dependency",
      "name": "blockedCommitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "blockingDependencies",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyBlockedWorkItem",
    "description": "依赖阻塞指定工作项",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "execution-gate"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "blocker"
    },
    "from": {
      "type": "Dependency",
      "name": "blockedWorkItem",
      "cardinality": "one"
    },
    "to": {
      "type": "WorkItem",
      "name": "blockingDependencies",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyBlockedProject",
    "description": "依赖阻塞指定项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "execution-gate"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "blocker"
    },
    "from": {
      "type": "Dependency",
      "name": "blockedProject",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "blockingDependencies",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyBlockedMilestone",
    "description": "依赖阻塞指定商业节点",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "execution-gate"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "blocker"
    },
    "from": {
      "type": "Dependency",
      "name": "blockedMilestone",
      "cardinality": "one"
    },
    "to": {
      "type": "CommercialMilestone",
      "name": "blockingDependencies",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DecisionProject",
    "description": "决定事项归属项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "Decision",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "decisions",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DecisionEvidence",
    "description": "决定依据证据",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "evidence"
    },
    "from": {
      "type": "Decision",
      "name": "basisEvidence",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "supportedDecision",
      "cardinality": "one"
    }
  },
  {
    "apiName": "DecisionSupersedes",
    "description": "旧决定指向替代它的新决定",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "Decision",
      "name": "supersededBy",
      "cardinality": "one"
    },
    "to": {
      "type": "Decision",
      "name": "supersedes",
      "cardinality": "many"
    }
  },
  {
    "apiName": "AssetProject",
    "description": "资产关联所属项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "delivery-hierarchy"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "Asset",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "assets",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommercialMilestoneProject",
    "description": "商业节点归属项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "commercial-settlement"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "CommercialMilestone",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "commercialMilestones",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommercialMilestoneCommitment",
    "description": "商业节点关联的验收承诺",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "commercial-settlement"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "CommercialMilestone",
      "name": "commitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "commercialMilestones",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommercialMilestoneReceipt",
    "description": "商业节点收款凭证",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "evidence"
    },
    "from": {
      "type": "CommercialMilestone",
      "name": "paymentReceipt",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "recordedMilestone",
      "cardinality": "one"
    }
  },
  {
    "apiName": "WorkItemOwnerPerson",
    "description": "工作项主负责人规范联系人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "WorkItem",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedWorkItems",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DependencyBlockerOwnerPerson",
    "description": "解除阻塞责任人规范联系人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "Dependency",
      "name": "blockerOwnerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedBlockers",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DecisionDeciderPerson",
    "description": "决定事项决策人规范联系人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "Decision",
      "name": "deciderPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "assignedDecisions",
      "cardinality": "many"
    }
  },
  {
    "apiName": "AssetOwnerOrg",
    "description": "公司资产所有者规范组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "Asset",
      "name": "ownerOrg",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "ownedAssets",
      "cardinality": "many"
    }
  },
  {
    "apiName": "AssetMaintainerPerson",
    "description": "公司资产维护责任人规范联系人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "Asset",
      "name": "maintainerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "maintainedAssets",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventOwner",
    "description": "公司行程主责任人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "properties": {
      "sourceAuthority": {
        "description": "来源对账在创建此边时写入的归属。历史未标记边保留原归属。",
        "schema": { "type": "string", "enum": ["mdn-source-reconciliation"] }
      }
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventOrganization",
    "description": "公司行程关联客户/合作组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "schedule-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "schedule"
    },
    "properties": {
      "sourceAuthority": {
        "description": "来源对账在创建此边时写入的归属。历史未标记边保留原归属。",
        "schema": { "type": "string", "enum": ["mdn-source-reconciliation"] }
      }
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventOpportunity",
    "description": "公司行程关联商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "schedule-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "schedule"
    },
    "properties": {
      "sourceAuthority": {
        "description": "来源对账在创建此边时写入的归属。历史未标记边保留原归属。",
        "schema": { "type": "string", "enum": ["mdn-source-reconciliation"] }
      }
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "opportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventProject",
    "description": "公司行程关联项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "schedule-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "schedule"
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventCommitment",
    "description": "公司行程关联承诺",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "schedule-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "schedule"
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "commitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ScheduleEventIntake",
    "description": "公司行程来源沟通线索单",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "schedule-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "schedule"
    },
    "from": {
      "type": "ScheduleEvent",
      "name": "sourceIntake",
      "cardinality": "one"
    },
    "to": {
      "type": "CommunicationIntake",
      "name": "scheduleEvents",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchOwner",
    "description": "外部动作单主责任人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "accountability"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchOrganization",
    "description": "外部动作单关联客户/合作组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "external-dispatch-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchOpportunity",
    "description": "外部动作单关联商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "external-dispatch-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "opportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchProject",
    "description": "外部动作单关联项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "external-dispatch-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchScheduleEvent",
    "description": "外部动作单关联公司行程",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "role",
        "name": "external-dispatch-context"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "scheduleEvent",
      "cardinality": "one"
    },
    "to": {
      "type": "ScheduleEvent",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ExternalDispatchOutreachThread",
    "description": "外部动作单关联外联线程",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance"
    },
    "from": {
      "type": "ExternalDispatch",
      "name": "outreachThread",
      "cardinality": "one"
    },
    "to": {
      "type": "OutreachThread",
      "name": "externalDispatches",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommercialMilestoneOwnerPerson",
    "description": "商业节点默认责任人（满足 Accountable 接口契约）",
    "typeClasses": [
      { "kind": "domain", "name": "commercial" },
      { "kind": "role", "name": "accountability" }
    ],
    "renderHints": { "prominent": true, "category": "ownership" },
    "from": { "type": "CommercialMilestone", "name": "ownerPerson", "cardinality": "one" },
    "to": { "type": "Person", "name": "ownedCommercialMilestones", "cardinality": "many" }
  },
  {
    "apiName": "FeishuTaskCompletionSignalWorkItem",
    "description": "飞书待办完成信号关联的权威公司工作项",
    "typeClasses": [
      { "kind": "domain", "name": "governance" },
      { "kind": "role", "name": "operational-support" }
    ],
    "renderHints": { "visibility": "hidden", "category": "operational-support" },
    "from": { "type": "FeishuTaskCompletionSignal", "name": "workItem", "cardinality": "one" },
    "to": { "type": "WorkItem", "name": "feishuCompletionSignals", "cardinality": "many" }
  },
  {
    "apiName": "WorkItemOpportunity",
    "description": "工作项关联的商机（支持售前、合伙合作与客户跟进待办直连商机）",
    "typeClasses": [
      { "kind": "domain", "name": "commercial" },
      { "kind": "role", "name": "execution-context" }
    ],
    "renderHints": { "prominent": true, "category": "commercial" },
    "from": { "type": "WorkItem", "name": "opportunity", "cardinality": "one" },
    "to": { "type": "Opportunity", "name": "workItems", "cardinality": "many" }
  },
  {
    "apiName": "WorkItemContactPerson",
    "description": "工作项关联的外部对接人或合作方联系人（独立于内部负责人 ownerPerson）",
    "typeClasses": [
      { "kind": "domain", "name": "crm" },
      { "kind": "role", "name": "counterparty" }
    ],
    "renderHints": { "prominent": true, "category": "crm" },
    "from": { "type": "WorkItem", "name": "contactPerson", "cardinality": "one" },
    "to": { "type": "Person", "name": "relatedWorkItems", "cardinality": "many" }
  },
  {
    "apiName": "DecisionOpportunity",
    "description": "待决事项关联的商机（使商务分诊与经营决策可直接追溯受影响商机）",
    "typeClasses": [
      { "kind": "domain", "name": "governance" },
      { "kind": "role", "name": "decision-context" }
    ],
    "renderHints": { "prominent": true, "category": "governance" },
    "from": { "type": "Decision", "name": "opportunity", "cardinality": "one" },
    "to": { "type": "Opportunity", "name": "decisions", "cardinality": "many" }
  }
];

const referenceString = { type: 'string', minLength: 1, maxLength: 200 };
const objectRef = type => ({
  type: 'object',
  properties: { type: type ? { ...referenceString, enum: [type] } : referenceString, id: referenceString },
  required: ['type', 'id'],
  additionalProperties: false,
});
const scheduleObservation = {
  apiName: 'RecordScheduleObservation',
  description: '核对现有公司日程的飞书日历实例与可选项目／承诺，发现冲突时保留原关联。',
  parameters: {
    type: 'object',
    properties: {
      scheduleEvent: objectRef('ScheduleEvent'),
      expectedRevision: { type: 'integer', minimum: 1 },
      calendar: {
        type: 'object',
        properties: { calendarId: referenceString, eventId: referenceString },
        required: ['calendarId', 'eventId'],
        additionalProperties: false,
      },
      project: objectRef('Project'),
      commitment: objectRef('Commitment'),
    },
    required: ['scheduleEvent', 'expectedRevision'],
    additionalProperties: false,
  },
};

export const executionActionTypes = [
  {
    "apiName": "LinkCrmRelationships",
    "description": "为 CRM 入库的联系人与商机幂等维护图谱关系链接（纯链接写操作，不修改对象属性）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "relationship-sync"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "crm",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "person": {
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
        "organizations": {
          "type": "array",
          "items": {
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
          "maxItems": 20
        },
        "opportunity": {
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
        "organization": {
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
        "primaryContact": {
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
        "referredByPerson": {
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
        "introducedBy": {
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
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [
      {
        "function": "CanLinkCrmRelationships",
        "arguments": {
          "person": {
            "parameter": "person"
          },
          "organizations": {
            "parameter": "organizations"
          },
          "opportunity": {
            "parameter": "opportunity"
          },
          "organization": {
            "parameter": "organization"
          },
          "primaryContact": {
            "parameter": "primaryContact"
          },
          "referredByPerson": {
            "parameter": "referredByPerson"
          },
          "introducedBy": {
            "parameter": "introducedBy"
          }
        },
        "message": "CRM 关系链接参数不完整或存在不存在的对象引用"
      }
    ],
    "function": "LinkCrmRelationships"
  },
  {
    "apiName": "RecordWorkItem",
    "description": "在项目下登记执行工作项并绑定规范主负责人与可选承诺",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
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
        "ownerPerson": {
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
        "commitment": {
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
        "opportunity": {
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
        "contactPerson": {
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
        "status": {
          "type": "string",
          "enum": [
            "todo",
            "in_progress",
            "blocked",
            "done",
            "cancelled"
          ]
        },
        "progressRatio": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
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
        "project",
        "id",
        "name",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "project": "Project",
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RecordWorkItem"
  },
  {
    "apiName": "UpdateWorkItemStatus",
    "description": "更新工作项执行状态与负责人链接",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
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
        "status": {
          "type": "string",
          "enum": [
            "todo",
            "in_progress",
            "blocked",
            "done",
            "cancelled"
          ]
        },
        "progressRatio": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
        },
        "ownerPerson": {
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
        "opportunity": {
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
        "contactPerson": {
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
        }
      },
      "required": [
        "workItem",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "workItem": "WorkItem"
    },
    "submissionCriteria": [],
    "function": "UpdateWorkItemStatus"
  },
  {
    "apiName": "RecordDependency",
    "description": "登记阻塞或前置依赖关系并通过唯一强类型链接绑定受影响 Blockable 对象",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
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
        "blockedTarget": {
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
        "blockedTarget",
        "reason"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "blockedTarget": "Blockable"
    },
    "submissionCriteria": [
      {
        "function": "CanRecordDependency",
        "arguments": {
          "blockedTarget": {
            "parameter": "blockedTarget"
          },
          "project": {
            "parameter": "project"
          },
          "blockerOwnerPerson": {
            "parameter": "blockerOwnerPerson"
          }
        },
        "message": "依赖关系受阻目标无效或关联对象不存在"
      }
    ],
    "function": "RecordDependency"
  },
  {
    "apiName": "ResolveDependency",
    "description": "解除或豁免一条活动依赖/阻塞",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dependency": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "status": {
          "type": "string",
          "enum": [
            "resolved",
            "waived"
          ]
        },
        "resolutionNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dependency",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dependency": "Dependency"
    },
    "submissionCriteria": [
      {
        "function": "CanResolveDependency",
        "arguments": {
          "dependency": {
            "parameter": "dependency"
          }
        },
        "message": "该依赖当前不是活动状态，不可重复解除"
      }
    ],
    "function": "ResolveDependency"
  },
  {
    "apiName": "RecordDecision",
    "description": "登记待决经营或交付事项（强制绑定规范决策人 Person）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance",
      "confirmRequired": false
    },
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
        "question": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "deciderPerson": {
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
        "affectedScope": {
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
        "opportunity": {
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
        "optionsSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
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
        "question",
        "deciderPerson",
        "affectedScope"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "deciderPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RecordDecision"
  },
  {
    "apiName": "ResolveDecision",
    "description": "作出决定或将既有决定标记为被新决定替代（被替代时永久保留原定案记录）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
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
        "decision": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "status": {
          "type": "string",
          "enum": [
            "decided",
            "superseded"
          ]
        },
        "decisionOutcome": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "rationale": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "supersededBy": {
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
        "supersededReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "basisEvidence": {
          "type": "object",
          "properties": {
            "sourceRef": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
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
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            },
            "notes": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "required": [
            "sourceRef",
            "sourceVersion",
            "occurredAt"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "decision",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "decision": "Decision"
    },
    "submissionCriteria": [
      {
        "function": "CanResolveDecision",
        "arguments": {
          "decision": {
            "parameter": "decision"
          },
          "status": {
            "parameter": "status"
          },
          "decisionOutcome": {
            "parameter": "decisionOutcome"
          },
          "rationale": {
            "parameter": "rationale"
          },
          "supersededBy": {
            "parameter": "supersededBy"
          },
          "supersededReason": {
            "parameter": "supersededReason"
          }
        },
        "message": "决定状态跃迁不合法：定案须提供 decisionOutcome 与 rationale；替代须提供有效的新 Decision（supersededBy）与替代原因"
      }
    ],
    "function": "ResolveDecision"
  },
  {
    "apiName": "RegisterAsset",
    "description": "登记公司资产、版本、规范所有组织/维护人链接与复用范围",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
        "ownerOrg": {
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
        "maintainerPerson": {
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
        "canonicalRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        "assetKind",
        "version",
        "ownerOrg",
        "maintainerPerson",
        "reuseScope",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerOrg": "Organization",
      "maintainerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RegisterAsset"
  },
  {
    "apiName": "UpdateAsset",
    "description": "更新公司资产版本、状态、归属组织或维护人链接",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "asset": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "ownerOrg": {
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
        "maintainerPerson": {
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
        "canonicalRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        },
        "sourceVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "asset",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "asset": "Asset"
    },
    "submissionCriteria": [],
    "function": "UpdateAsset"
  },
  {
    "apiName": "RecordCommercialMilestone",
    "description": "登记合同或 SOW 商业约定与款项节点",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
        "contractRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "triggerCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "commitment": {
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
        "amount": {
          "type": "number",
          "minimum": 0
        },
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
            "TWD"
          ]
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
        },
        "requiresAcceptedCommitment": {
          "type": "boolean"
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
        "project",
        "id",
        "name",
        "contractRef",
        "triggerCondition"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "project": "Project"
    },
    "submissionCriteria": [],
    "function": "RecordCommercialMilestone"
  },
  {
    "apiName": "AdvanceCommercialMilestone",
    "description": "按合法状态机推进商业款项节点（需验收与收款凭证均在 Guard 强制校验）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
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
        "milestone": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "CommercialMilestone"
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
        "status": {
          "type": "string",
          "enum": [
            "trigger_met",
            "invoiced",
            "paid",
            "disputed",
            "waived"
          ]
        },
        "invoiceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentEvidenceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentReceipt": {
          "type": "object",
          "properties": {
            "sourceRef": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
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
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            },
            "notes": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "required": [
            "sourceRef",
            "sourceVersion",
            "occurredAt"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "milestone",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "milestone": "CommercialMilestone"
    },
    "submissionCriteria": [
      {
        "function": "CanAdvanceCommercialMilestone",
        "arguments": {
          "milestone": {
            "parameter": "milestone"
          },
          "status": {
            "parameter": "status"
          },
          "invoiceRef": {
            "parameter": "invoiceRef"
          },
          "paymentEvidenceRef": {
            "parameter": "paymentEvidenceRef"
          },
          "paymentReceipt": {
            "parameter": "paymentReceipt"
          }
        },
        "message": "商业节点不可推进：不合法的状态跃迁、关联承诺未获正式验收，或缺少必需的发票/收款凭证"
      }
    ],
    "function": "AdvanceCommercialMilestone"
  },
  {
    "apiName": "UpdateScheduleEventStatus",
    "description": "按合法状态机更新公司行程状态（仅限操作者独占）；时间、地点和议程以日历为准：改期请用 RequestScheduleEventReschedule，地点和议程请在日历中修改",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "status": {
          "type": "string",
          "enum": [
            "tentative",
            "confirmed",
            "synced",
            "completed",
            "cancelled"
          ]
        },
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "location": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "agendaSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        }
      },
      "required": [
        "scheduleEvent",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "scheduleEvent": "ScheduleEvent"
    },
    "submissionCriteria": [
      {
        "function": "CanUpdateScheduleEventStatus",
        "arguments": {
          "scheduleEvent": {
            "parameter": "scheduleEvent"
          },
          "status": {
            "parameter": "status"
          },
          "startAt": {
            "parameter": "startAt"
          },
          "endAt": {
            "parameter": "endAt"
          }
        },
        "message": "公司行程状态跃迁不合法（终态 completed/cancelled 不可再变更，或结束时间须晚于开始时间）"
      }
    ],
    "function": "UpdateScheduleEventStatus"
  },
  {
    "apiName": "RequestScheduleEventReschedule",
    "description": "改期公司行程：向日历发送新的时间（无外部参会人的内部行程自动执行，其余先审批）；新时间等日历同步回来后才显示（仅限操作者独占）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "ownerPerson": {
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
        "calendarId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "summary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        }
      },
      "required": [
        "scheduleEvent",
        "startAt",
        "endAt",
        "reason",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "scheduleEvent": "ScheduleEvent",
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RequestScheduleEventReschedule"
  },
  {
    ...scheduleObservation,
    objectParameters: { scheduleEvent: 'ScheduleEvent' },
    submissionCriteria: [],
    function: scheduleObservation.apiName,
  },
  {
    "apiName": "ReconcileSourceLinks",
    "description": "按数据源写入的 ID 字段（ownerPersonId、matchedOrganizationId、matchedOpportunityId）对账行程与来源证据的关系链接：仅自动替换或清除已标记来源归属的边，保留历史边。待确认项可通过 InspectSourceLinks 查询。",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "automation"
      }
    ],
    "renderHints": {
      "category": "delivery"
    },
    "parameters": {
      "type": "object",
      "properties": {
        "object": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent",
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
        }
      },
      "required": [
        "object"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "object": "ProvenanceTracked"
    },
    "submissionCriteria": [],
    "function": "ReconcileSourceLinks"
  },
  {
    "apiName": "ReconcileTargetLinks",
    "description": "人员、组织或商机新增后，按当前来源 ID 补全指向该目标的行程和来源证据链接",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "automation"
      }
    ],
    "renderHints": {
      "category": "delivery"
    },
    "parameters": {
      "type": "object",
      "properties": {
        "object": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "Person",
                "Organization",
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
        }
      },
      "required": [
        "object"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "object": "ProvenanceTracked"
    },
    "submissionCriteria": [],
    "function": "ReconcileTargetLinks"
  },
  {
    "apiName": "RequestSelfExternalAction",
    "description": "Tier 1 自控外部动作（仅限本人无外邀日历增改删、任务、邮件草稿、新建文档/目录），提交即进入 Foundry action_effects 事务出盒由 indexer 自动执行",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dedupeKey": {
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "task_reopen",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share",
            "task_update"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "payloadJson": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "ownerPerson": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "organization": {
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
        "opportunity": {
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
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "dedupeKey",
        "name",
        "connector",
        "operation",
        "targetSummary",
        "payloadJson",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RequestSelfExternalAction"
  },
  {
    "apiName": "StageExternalDispatch",
    "description": "Tier 2 高风险对外动作起草（发飞书消息、发飞书邮件、发 Gmail、外邀日历参会人、对外共享文档/Drive），严禁直接触发外部副作用，须经人工审阅批准后才可放行",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dedupeKey": {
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "task_reopen",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share",
            "task_update"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "payloadJson": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "ownerPerson": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "organization": {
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
        "opportunity": {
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
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "dedupeKey",
        "name",
        "connector",
        "operation",
        "targetSummary",
        "payloadJson",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "StageExternalDispatch"
  },
  {
    "apiName": "ApproveExternalDispatch",
    "description": "人工批准待审阅的 Tier 2 外部动作单（pending_approval -> approved，触发 Automate 自动入盒执行）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "approvalNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dispatch": "ExternalDispatch"
    },
    "submissionCriteria": [
      {
        "function": "CanApproveExternalDispatch",
        "arguments": {
          "dispatch": {
            "parameter": "dispatch"
          }
        },
        "message": "仅 pending_approval 状态的外部动作单可批准放行"
      }
    ],
    "function": "ApproveExternalDispatch"
  },
  {
    "apiName": "RejectExternalDispatch",
    "description": "人工驳回待审阅的 Tier 2 外部动作单（pending_approval/draft -> rejected，永不触发外部副作用）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "approvalNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision",
        "approvalNote"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dispatch": "ExternalDispatch"
    },
    "submissionCriteria": [
      {
        "function": "CanRejectExternalDispatch",
        "arguments": {
          "dispatch": {
            "parameter": "dispatch"
          }
        },
        "message": "仅 draft 或 pending_approval 状态的外部动作单可驳回"
      }
    ],
    "function": "RejectExternalDispatch"
  },
  {
    "apiName": "ExecuteApprovedExternalDispatch",
    "description": "将已获人工批准（approved）的 Tier 2 外部动作单原子写入 Foundry action_effects 事务出盒交由 indexer 执行",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dispatch": "ExternalDispatch"
    },
    "submissionCriteria": [
      {
        "function": "CanExecuteApprovedExternalDispatch",
        "arguments": {
          "dispatch": {
            "parameter": "dispatch"
          }
        },
        "message": "外部动作单尚未获人工批准（须为 approved 状态），禁止触发外部副作用"
      }
    ],
    "function": "ExecuteApprovedExternalDispatch"
  },
  {
    "apiName": "RecordExternalDispatchReceipt",
    "description": "回写 Foundry indexer 执行飞书/GWS Effect 后的真实外部回执 ID 与状态（dispatched / failed）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "status": {
          "type": "string",
          "enum": [
            "dispatched",
            "failed"
          ]
        },
        "externalResourceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "dispatchReceipt": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dispatch": "ExternalDispatch"
    },
    "submissionCriteria": [],
    "function": "RecordExternalDispatchReceipt"
  },
  {
    "apiName": "UpdateExternalDispatchDraft",
    "description": "在人工审阅批准前更新 pending_approval / draft 状态 ExternalDispatch 的收件人、主题、正文或发送操作",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "mutation"
      },
      {
        "kind": "governance",
        "name": "operator-exclusive"
      }
    ],
    "renderHints": {
      "prominent": false,
      "category": "commercial",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_task",
            "feishu_mail",
            "feishu_im",
            "feishu_doc",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "payloadJson": {
          "type": "string",
          "minLength": 2,
          "maxLength": 20000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "dispatch": "ExternalDispatch"
    },
    "submissionCriteria": [],
    "function": "UpdateExternalDispatchDraft"
  },
  {
    "apiName": "ApplyFeishuTaskCompletion",
    "description": "验证恰当绑定的原飞书待办已完成，然后关闭公司工作项。",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
    "objectParameters": {
      "workItem": "WorkItem"
    },
    "submissionCriteria": [
      {
        "function": "CanApplyFeishuTaskCompletion",
        "arguments": {
          "workItem": {
            "parameter": "workItem"
          },
          "expectedRevision": {
            "parameter": "expectedRevision"
          },
          "taskGuid": {
            "parameter": "taskGuid"
          }
        },
        "message": "未核验同一条飞书待办完成，或账本绑定已改变"
      }
    ],
    "function": "ApplyFeishuTaskCompletion"
  },
  {
    "apiName": "ReconcileFeishuTaskCompletionSignal",
    "description": "从已绑定的飞书完成事件感知并核验同一待办的完成状态",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
    "objectParameters": {
      "signal": "FeishuTaskCompletionSignal"
    },
    "submissionCriteria": [
      {
        "function": "CanReconcileFeishuTaskCompletionSignal",
        "arguments": {
          "signal": {
            "parameter": "signal"
          }
        },
        "message": "当前未确认原飞书待办完成，或已有匹配结果"
      }
    ],
    "function": "ReconcileFeishuTaskCompletionSignal"
  },
  {
    "apiName": "RecordOperationalTelemetry",
    "description": "幂等登记已脱敏的采集健康检查、数据缺口、补录与对账遥测记录至 OperationalTelemetryRecord（不写入业务 Evidence）",
    "typeClasses": [
      { "kind": "domain", "name": "governance" },
      { "kind": "action-kind", "name": "operational-telemetry" }
    ],
    "renderHints": { "visibility": "hidden", "category": "operational-support" },
    "parameters": {
      "type": "object",
      "properties": {
        "id": { "type": "string", "minLength": 1, "maxLength": 200 },
        "name": { "type": "string", "minLength": 1, "maxLength": 500 },
        "telemetryKind": {
          "type": "string",
          "enum": ["DataSourceHealth", "DataGap", "BackfillRun", "DataReconciliation", "PipelineHealth", "IntegrityAudit"]
        },
        "channel": { "type": "string", "minLength": 1, "maxLength": 100 },
        "sourceSystem": { "type": "string", "minLength": 1, "maxLength": 100 },
        "sourceId": { "type": "string", "minLength": 1, "maxLength": 200 },
        "sourceRef": { "type": "string", "minLength": 1, "maxLength": 500 },
        "sourceVersion": { "type": "string", "minLength": 1, "maxLength": 200 },
        "occurredAt": { "type": "string", "format": "date-time" },
        "confirmationState": { "type": "string", "enum": ["unconfirmed", "provisional", "confirmed", "superseded", "revoked"] },
        "metricsJson": { "type": "string", "minLength": 2, "maxLength": 4000 }
      },
      "required": ["id", "name", "telemetryKind", "channel", "sourceRef", "metricsJson"],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [],
    "function": "RecordOperationalTelemetry"
  }
];

export const executionFunctionTypes = [
  {
    "apiName": "LinkCrmRelationships",
    "description": "为 CRM 入库的联系人与商机幂等维护图谱关系链接（纯链接写操作，不修改对象属性）",
    "parameters": {
      "type": "object",
      "properties": {
        "person": {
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
        "organizations": {
          "type": "array",
          "items": {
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
          "maxItems": 20
        },
        "opportunity": {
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
        "organization": {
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
        "primaryContact": {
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
        "referredByPerson": {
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
        "introducedBy": {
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
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RecordWorkItem",
    "description": "在项目下登记执行工作项并绑定规范主负责人与可选承诺",
    "parameters": {
      "type": "object",
      "properties": {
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
        "ownerPerson": {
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
        "commitment": {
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
        "opportunity": {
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
        "contactPerson": {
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
        "status": {
          "type": "string",
          "enum": [
            "todo",
            "in_progress",
            "blocked",
            "done",
            "cancelled"
          ]
        },
        "progressRatio": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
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
        "project",
        "id",
        "name",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "UpdateWorkItemStatus",
    "description": "更新工作项执行状态与负责人链接",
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
        "status": {
          "type": "string",
          "enum": [
            "todo",
            "in_progress",
            "blocked",
            "done",
            "cancelled"
          ]
        },
        "progressRatio": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
        },
        "ownerPerson": {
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
        "opportunity": {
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
        "contactPerson": {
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
        }
      },
      "required": [
        "workItem",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RecordDependency",
    "description": "登记阻塞或前置依赖关系并通过唯一强类型链接绑定受影响 Blockable 对象",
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
        "blockedTarget": {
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
        "blockedTarget",
        "reason"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ResolveDependency",
    "description": "解除或豁免一条活动依赖/阻塞",
    "parameters": {
      "type": "object",
      "properties": {
        "dependency": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "status": {
          "type": "string",
          "enum": [
            "resolved",
            "waived"
          ]
        },
        "resolutionNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dependency",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RecordDecision",
    "description": "登记待决经营或交付事项（强制绑定规范决策人 Person）",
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
        "question": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "deciderPerson": {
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
        "affectedScope": {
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
        "opportunity": {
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
        "optionsSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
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
        "question",
        "deciderPerson",
        "affectedScope"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ResolveDecision",
    "description": "作出决定或将既有决定标记为被新决定替代（被替代时永久保留原定案记录）",
    "parameters": {
      "type": "object",
      "properties": {
        "decision": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "status": {
          "type": "string",
          "enum": [
            "decided",
            "superseded"
          ]
        },
        "decisionOutcome": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "rationale": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "supersededBy": {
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
        "supersededReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "basisEvidence": {
          "type": "object",
          "properties": {
            "sourceRef": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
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
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            },
            "notes": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "required": [
            "sourceRef",
            "sourceVersion",
            "occurredAt"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "decision",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RegisterAsset",
    "description": "登记公司资产、版本、规范所有组织/维护人链接与复用范围",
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
        "ownerOrg": {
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
        "maintainerPerson": {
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
        "canonicalRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        "assetKind",
        "version",
        "ownerOrg",
        "maintainerPerson",
        "reuseScope",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "UpdateAsset",
    "description": "更新公司资产版本、状态、归属组织或维护人链接",
    "parameters": {
      "type": "object",
      "properties": {
        "asset": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "ownerOrg": {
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
        "maintainerPerson": {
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
        "canonicalRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        },
        "sourceVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "asset",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RecordCommercialMilestone",
    "description": "登记合同或 SOW 商业约定与款项节点",
    "parameters": {
      "type": "object",
      "properties": {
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
        "contractRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "triggerCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "commitment": {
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
        "amount": {
          "type": "number",
          "minimum": 0
        },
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
            "TWD"
          ]
        },
        "dueAt": {
          "type": "string",
          "format": "date-time"
        },
        "requiresAcceptedCommitment": {
          "type": "boolean"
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
        "project",
        "id",
        "name",
        "contractRef",
        "triggerCondition"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "AdvanceCommercialMilestone",
    "description": "按合法状态机推进商业款项节点（需验收与收款凭证均在 Guard 强制校验）",
    "parameters": {
      "type": "object",
      "properties": {
        "milestone": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "CommercialMilestone"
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
        "status": {
          "type": "string",
          "enum": [
            "trigger_met",
            "invoiced",
            "paid",
            "disputed",
            "waived"
          ]
        },
        "invoiceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentEvidenceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentReceipt": {
          "type": "object",
          "properties": {
            "sourceRef": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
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
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            },
            "notes": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "required": [
            "sourceRef",
            "sourceVersion",
            "occurredAt"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "milestone",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "UpdateScheduleEventStatus",
    "description": "按合法状态机更新公司行程状态（仅限操作者独占）；时间、地点和议程以日历为准：改期请用 RequestScheduleEventReschedule，地点和议程请在日历中修改",
    "parameters": {
      "type": "object",
      "properties": {
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "status": {
          "type": "string",
          "enum": [
            "tentative",
            "confirmed",
            "synced",
            "completed",
            "cancelled"
          ]
        },
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "location": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "agendaSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        }
      },
      "required": [
        "scheduleEvent",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RequestScheduleEventReschedule",
    "description": "改期公司行程：向日历发送新的时间（无外部参会人的内部行程自动执行，其余先审批）；新时间等日历同步回来后才显示（仅限操作者独占）",
    "parameters": {
      "type": "object",
      "properties": {
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "ownerPerson": {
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
        "calendarId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "summary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "description": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        }
      },
      "required": [
        "scheduleEvent",
        "startAt",
        "endAt",
        "reason",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "InspectSourceLinks",
    "description": "只读检查五类来源关系的当前目标、归属、拟变更及待确认原因。",
    "parameters": {
      "type": "object",
      "properties": {
        "object": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent",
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
        }
      },
      "required": [
        "object"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "object": { "type": "object", "additionalProperties": true },
        "differences": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
        "skipped": { "type": "string" }
      },
      "required": ["object", "differences"],
      "additionalProperties": false
    }
  },
  {
    ...scheduleObservation,
    returns: objectRef(),
    edits: true,
  },
  {
    "apiName": "ReconcileSourceLinks",
    "description": "按数据源写入的 ID 字段（ownerPersonId、matchedOrganizationId、matchedOpportunityId）对账行程与来源证据的关系链接：仅自动替换或清除已标记来源归属的边，保留历史边。待确认项可通过 InspectSourceLinks 查询。",
    "parameters": {
      "type": "object",
      "properties": {
        "object": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent",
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
        }
      },
      "required": [
        "object"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ReconcileTargetLinks",
    "description": "人员、组织或商机新增后，按当前来源 ID 补全指向该目标的行程和来源证据链接",
    "parameters": {
      "type": "object",
      "properties": {
        "object": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "Person",
                "Organization",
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
        }
      },
      "required": [
        "object"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RequestSelfExternalAction",
    "description": "Tier 1 自控外部动作（仅限本人无外邀日历增改删、任务、邮件草稿、新建文档/目录），提交即进入 Foundry action_effects 事务出盒由 indexer 自动执行",
    "parameters": {
      "type": "object",
      "properties": {
        "dedupeKey": {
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "task_reopen",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share",
            "task_update"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "payloadJson": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "ownerPerson": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "organization": {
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
        "opportunity": {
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
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "dedupeKey",
        "name",
        "connector",
        "operation",
        "targetSummary",
        "payloadJson",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "StageExternalDispatch",
    "description": "Tier 2 高风险对外动作起草（发飞书消息、发飞书邮件、发 Gmail、外邀日历参会人、对外共享文档/Drive），严禁直接触发外部副作用，须经人工审阅批准后才可放行",
    "parameters": {
      "type": "object",
      "properties": {
        "dedupeKey": {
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "task_reopen",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share",
            "task_update"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "payloadJson": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "ownerPerson": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "organization": {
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
        "opportunity": {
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
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "dedupeKey",
        "name",
        "connector",
        "operation",
        "targetSummary",
        "payloadJson",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ApproveExternalDispatch",
    "description": "人工批准待审阅的 Tier 2 外部动作单（pending_approval -> approved，触发 Automate 自动入盒执行）",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "approvalNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RejectExternalDispatch",
    "description": "人工驳回待审阅的 Tier 2 外部动作单（pending_approval/draft -> rejected，永不触发外部副作用）",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "approvalNote": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision",
        "approvalNote"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ExecuteApprovedExternalDispatch",
    "description": "将已获人工批准（approved）的 Tier 2 外部动作单原子写入 Foundry action_effects 事务出盒交由 indexer 执行",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "RecordExternalDispatchReceipt",
    "description": "回写 Foundry indexer 执行飞书/GWS Effect 后的真实外部回执 ID 与状态（dispatched / failed）",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "status": {
          "type": "string",
          "enum": [
            "dispatched",
            "failed"
          ]
        },
        "externalResourceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "dispatchReceipt": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision",
        "status"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "CanLinkCrmRelationships",
    "description": "校验至少指定一项链接操作且所有引用对象均已存在",
    "parameters": {
      "type": "object",
      "properties": {
        "person": {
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
        "organizations": {
          "type": "array",
          "items": {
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
          "maxItems": 20
        },
        "opportunity": {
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
        "organization": {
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
        "primaryContact": {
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
        "referredByPerson": {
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
        "introducedBy": {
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
        }
      },
      "required": [],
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
    "apiName": "CanRecordDependency",
    "description": "校验唯一受阻 Blockable 目标与可选关联对象存在",
    "parameters": {
      "type": "object",
      "properties": {
        "blockedTarget": {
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
        }
      },
      "required": [
        "blockedTarget"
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
    "apiName": "CanResolveDependency",
    "description": "仅活动中的依赖可解除或豁免",
    "parameters": {
      "type": "object",
      "properties": {
        "dependency": {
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
        }
      },
      "required": [
        "dependency"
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
    "apiName": "CanResolveDecision",
    "description": "校验决定状态跃迁、必填结论/依据，以及替代决定指向有效不同 Decision",
    "parameters": {
      "type": "object",
      "properties": {
        "decision": {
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
        "status": {
          "type": "string",
          "enum": [
            "decided",
            "superseded"
          ]
        },
        "decisionOutcome": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "rationale": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "supersededBy": {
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
        "supersededReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "decision",
        "status"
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
    "apiName": "CanAdvanceCommercialMilestone",
    "description": "按共享状态机表严格校验商业节点流转（paid 仅可由 invoiced 到达）、正式验收结论、开票引用与收款凭证",
    "parameters": {
      "type": "object",
      "properties": {
        "milestone": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "CommercialMilestone"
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
        "status": {
          "type": "string",
          "enum": [
            "trigger_met",
            "invoiced",
            "paid",
            "disputed",
            "waived"
          ]
        },
        "invoiceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentEvidenceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "paymentReceipt": {
          "type": "object",
          "properties": {
            "sourceRef": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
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
            "confirmationState": {
              "type": "string",
              "enum": [
                "unconfirmed",
                "provisional",
                "confirmed",
                "superseded",
                "revoked"
              ]
            },
            "notes": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "required": [
            "sourceRef",
            "sourceVersion",
            "occurredAt"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "milestone",
        "status"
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
    "apiName": "CanUpdateScheduleEventStatus",
    "description": "按共享状态机表校验公司行程状态跃迁及起止时间合法性",
    "parameters": {
      "type": "object",
      "properties": {
        "scheduleEvent": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ScheduleEvent"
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
        "status": {
          "type": "string",
          "enum": [
            "tentative",
            "confirmed",
            "synced",
            "completed",
            "cancelled"
          ]
        },
        "startAt": {
          "type": "string",
          "format": "date-time"
        },
        "endAt": {
          "type": "string",
          "format": "date-time"
        }
      },
      "required": [
        "scheduleEvent",
        "status"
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
    "apiName": "CanApproveExternalDispatch",
    "description": "仅处于 pending_approval 状态的外部动作单可批准放行",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "dispatch"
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
    "apiName": "CanRejectExternalDispatch",
    "description": "仅处于 draft 或 pending_approval 状态的外部动作单可驳回",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "dispatch"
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
    "apiName": "CanExecuteApprovedExternalDispatch",
    "description": "仅已获人工批准（approved）的外部动作单可进入 action_effects 事务出盒执行",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "dispatch"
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
    "apiName": "ListActiveOpportunities",
    "description": "经营首页问题 3：批量查询推进中的商机列表与按币种汇总金额",
    "parameters": {
      "type": "object",
      "properties": {
        "ownerPersonId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "ownerName": {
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
        "pipelineTrack": {
          "type": "string",
          "enum": [
            "client_sales",
            "partner_ecosystem",
            "fundraising_vc",
            "talent_recruiting",
            "internal_other"
          ]
        },
        "opportunityType": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "channel",
            "financing",
            "recruiting",
            "research"
          ]
        },
        "excludeRecruiting": {
          "type": "boolean"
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
    "apiName": "ListUpcomingCompanySchedules",
    "description": "批量查询公司业务行程（仅含 MDNCompany 业务行程）及其关联组织、商机、项目、承诺与飞书日历同步状态",
    "parameters": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string",
          "enum": [
            "tentative",
            "confirmed",
            "synced",
            "completed",
            "cancelled"
          ]
        },
        "calendarSyncState": {
          "type": "string",
          "enum": [
            "pending",
            "synced",
            "skipped",
            "failed"
          ]
        },
        "fromTime": {
          "type": "string",
          "format": "date-time"
        },
        "toTime": {
          "type": "string",
          "format": "date-time"
        },
        "organizationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "includeCancelled": {
          "type": "boolean"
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
        "pendingSyncCount": {
          "type": "integer",
          "minimum": 0
        },
        "syncedCount": {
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
                      "ScheduleEvent"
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
              "eventKind": {
                "type": "string",
                "enum": [
                  "client_meeting",
                  "sales_demo",
                  "delivery_review",
                  "partner_sync",
                  "internal_meeting",
                  "travel_business",
                  "milestone_deadline"
                ]
              },
              "status": {
                "type": "string",
                "enum": [
                  "tentative",
                  "confirmed",
                  "synced",
                  "completed",
                  "cancelled"
                ]
              },
              "startAt": {
                "type": "string",
                "format": "date-time"
              },
              "endAt": {
                "type": "string",
                "format": "date-time"
              },
              "location": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "agendaSummary": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "sourceChannel": {
                "type": "string",
                "enum": [
                  "wechat",
                  "feishu_im",
                  "feishu_mail",
                  "gmail",
                  "sms",
                  "phone_notif",
                  "manual"
                ]
              },
              "externalCalendarProvider": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "externalCalendarId": { "type": ["string", "null"] },
            "externalCalendarEventId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "calendarSyncState": {
                "type": "string",
                "enum": [
                  "pending",
                  "synced",
                  "skipped",
                  "failed"
                ]
              },
              "dataScope": {
                "type": "string",
                "enum": [
                  "company_internal",
                  "project_restricted",
                  "client_confidential",
                  "public_safe"
                ]
              },
              "dedupeKey": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "ownerPersonId": {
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
              "ownerPersonName": {
                "type": [
                  "string",
                  "null"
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
              "opportunityId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "opportunityRef": {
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
              "opportunityName": {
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
              "projectName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "commitmentId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "commitmentRef": {
                "anyOf": [
                  {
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
                  {
                    "type": "null"
                  }
                ]
              },
              "commitmentName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "sourceIntakeId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "sourceIntakeRef": {
                "anyOf": [
                  {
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
              "eventKind",
              "status",
              "startAt",
              "endAt",
              "location",
              "agendaSummary",
              "sourceChannel",
              "externalCalendarProvider",
              "externalCalendarEventId",
              "calendarSyncState",
              "dataScope",
              "dedupeKey",
              "ownerPersonId",
              "ownerPersonRef",
              "ownerPersonName",
              "organizationId",
              "organizationRef",
              "organizationName",
              "opportunityId",
              "opportunityRef",
              "opportunityName",
              "projectId",
              "projectRef",
              "projectName",
              "commitmentId",
              "commitmentRef",
              "commitmentName",
              "sourceIntakeId",
              "sourceIntakeRef",
              "revision"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "count",
        "pendingSyncCount",
        "syncedCount",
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
    "apiName": "ListExternalDispatches",
    "description": "批量查询公司侧飞书/GWS 外部动作审计单（含分级治理状态、外部回执 ID 及关联对象）",
    "parameters": {
      "type": "object",
      "properties": {
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_im",
            "feishu_mail",
            "feishu_task",
            "feishu_docs",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "governanceTier": {
          "type": "string",
          "enum": [
            "tier1_auto",
            "tier2_hitl"
          ]
        },
        "status": {
          "type": "string",
          "enum": [
            "draft",
            "pending_approval",
            "approved",
            "queued",
            "dispatched",
            "failed",
            "rejected",
            "cancelled"
          ]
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
        "pendingApprovalCount": {
          "type": "integer",
          "minimum": 0
        },
        "queuedCount": {
          "type": "integer",
          "minimum": 0
        },
        "dispatchedCount": {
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
                      "ExternalDispatch"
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
              "connector": {
                "type": "string",
                "enum": [
                  "feishu_calendar",
                  "feishu_im",
                  "feishu_mail",
                  "feishu_task",
                  "feishu_docs",
                  "feishu_drive",
                  "gws_calendar",
                  "gws_gmail",
                  "gws_drive"
                ]
              },
              "operation": {
                "type": "string",
                "enum": [
                  "calendar_create",
                  "calendar_update",
                  "calendar_delete",
                  "calendar_invite",
                  "task_create",
                  "task_complete",
                  "task_reopen",
                  "mail_draft",
                  "mail_send",
                  "im_send",
                  "doc_create",
                  "drive_create_folder",
                  "drive_share",
                  "task_update"
                ]
              },
              "governanceTier": {
                "type": "string",
                "enum": [
                  "tier1_auto",
                  "tier2_hitl"
                ]
              },
              "status": {
                "type": "string",
                "enum": [
                  "draft",
                  "pending_approval",
                  "approved",
                  "queued",
                  "dispatched",
                  "failed",
                  "rejected",
                  "cancelled"
                ]
              },
              "targetSummary": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "payloadJson": {
                "type": "string",
                "minLength": 1,
                "maxLength": 8000
              },
              "externalResourceId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "approvalNote": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "dispatchReceipt": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "dataScope": {
                "type": "string",
                "enum": [
                  "company_internal",
                  "project_restricted",
                  "client_confidential",
                  "public_safe"
                ]
              },
              "dedupeKey": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80,
                "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
              },
              "ownerPersonId": {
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
              "opportunityId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "opportunityRef": {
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
              "scheduleEventId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "scheduleEventRef": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "type": {
                        "type": "string",
                        "enum": [
                          "ScheduleEvent"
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
              "recordedAt": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "updatedAt": {
                "type": [
                  "string",
                  "null"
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
              "connector",
              "operation",
              "governanceTier",
              "status",
              "targetSummary",
              "payloadJson",
              "externalResourceId",
              "approvalNote",
              "dispatchReceipt",
              "dataScope",
              "dedupeKey",
              "ownerPersonId",
              "ownerPersonRef",
              "organizationId",
              "organizationRef",
              "opportunityId",
              "opportunityRef",
              "projectId",
              "projectRef",
              "scheduleEventId",
              "scheduleEventRef",
              "recordedAt",
              "updatedAt",
              "revision"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "count",
        "pendingApprovalCount",
        "queuedCount",
        "dispatchedCount",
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
    "apiName": "UpdateExternalDispatchDraft",
    "description": "在人工审阅批准前更新 pending_approval / draft 状态 ExternalDispatch 的收件人、主题、正文或发送操作",
    "parameters": {
      "type": "object",
      "properties": {
        "dispatch": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ExternalDispatch"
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
        "connector": {
          "type": "string",
          "enum": [
            "feishu_calendar",
            "feishu_task",
            "feishu_mail",
            "feishu_im",
            "feishu_doc",
            "feishu_drive",
            "gws_calendar",
            "gws_gmail",
            "gws_drive"
          ]
        },
        "operation": {
          "type": "string",
          "enum": [
            "calendar_create",
            "calendar_update",
            "calendar_delete",
            "calendar_invite",
            "task_create",
            "task_complete",
            "mail_draft",
            "mail_send",
            "im_send",
            "doc_create",
            "drive_create_folder",
            "drive_share"
          ]
        },
        "targetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "payloadJson": {
          "type": "string",
          "minLength": 2,
          "maxLength": 20000
        }
      },
      "required": [
        "dispatch",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "returns": {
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ReadScheduleEventSnapshot",
    "description": "D1 Pipeline Backing DataSource 读取器：用于 ScheduleEventSource 飞书/日历公司行程快照摄入",
    "parameters": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "maxItems": 500
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "sourceSystem": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          }
        }
      },
      "required": [
        "sourceSystem",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "datasource-reader"
      }
    ],
    "renderHints": {
      "category": "ingestion"
    }
  },
  {
    "apiName": "ReadSalesAssetSnapshot",
    "description": "D1 Pipeline Backing DataSource 读取器：用于 SalesAssetSource 本地 Forge/sales 销售物料库快照摄入",
    "parameters": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "maxItems": 500
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "sourceSystem": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          }
        }
      },
      "required": [
        "sourceSystem",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "datasource-reader"
      }
    ],
    "renderHints": {
      "category": "ingestion"
    }
  },
  {
    "apiName": "ApplyFeishuTaskCompletion",
    "description": "验证恰当绑定的原飞书待办已完成，然后关闭公司工作项。",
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ReconcileFeishuTaskCompletionSignal",
    "description": "从已绑定的飞书完成事件感知并核验同一待办的完成状态",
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
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "action-mutation"
      }
    ],
    "renderHints": {
      "category": "mutation"
    },
    "edits": true
  },
  {
    "apiName": "ReadFeishuTaskCompletionSignals",
    "description": "Read the minimal provider task-completion signal rows; live input must originate from exact bound GUID transport",
    "parameters": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "maxItems": 500
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "sourceSystem": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object"
          }
        }
      },
      "required": [
        "sourceSystem",
        "items"
      ],
      "additionalProperties": false
    },
    "typeClasses": [
      {
        "kind": "function-kind",
        "name": "datasource-reader"
      }
    ],
    "renderHints": {
      "category": "ingestion"
    }
  },
  {
    "apiName": "RecordOperationalTelemetry",
    "description": "写入已脱敏的运维遥测审计记录至 OperationalTelemetryRecord",
    "edits": true,
    "parameters": {
      "type": "object",
      "properties": {
        "id": { "type": "string", "minLength": 1, "maxLength": 200 },
        "name": { "type": "string", "minLength": 1, "maxLength": 500 },
        "telemetryKind": {
          "type": "string",
          "enum": ["DataSourceHealth", "DataGap", "BackfillRun", "DataReconciliation", "PipelineHealth", "IntegrityAudit"]
        },
        "channel": { "type": "string", "minLength": 1, "maxLength": 100 },
        "sourceSystem": { "type": "string", "minLength": 1, "maxLength": 100 },
        "sourceId": { "type": "string", "minLength": 1, "maxLength": 200 },
        "sourceRef": { "type": "string", "minLength": 1, "maxLength": 500 },
        "sourceVersion": { "type": "string", "minLength": 1, "maxLength": 200 },
        "occurredAt": { "type": "string", "format": "date-time" },
        "confirmationState": { "type": "string", "enum": ["unconfirmed", "provisional", "confirmed", "superseded", "revoked"] },
        "metricsJson": { "type": "string", "minLength": 2, "maxLength": 4000 }
      },
      "required": ["id", "name", "telemetryKind", "channel", "sourceRef", "metricsJson"],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "type": { "type": "string", "enum": ["OperationalTelemetryRecord"] },
        "id": { "type": "string" }
      },
      "required": ["type", "id"],
      "additionalProperties": false
    },
    "typeClasses": [{ "kind": "function-kind", "name": "action-edit" }],
    "renderHints": { "visibility": "hidden", "category": "operational-support" }
  }
];

export const executionDataSources = [
  {
    "apiName": "ScheduleEventSource",
    "objectType": "ScheduleEvent",
    "function": "ReadScheduleEventSnapshot",
    "properties": {
      "externalCalendarId": "externalCalendarId",
      "relationshipReview": "relationshipReview",
      "id": "id",
      "name": "name",
      "eventKind": "eventKind",
      "status": "status",
      "startAt": "startAt",
      "endAt": "endAt",
      "location": "location",
      "agendaSummary": "agendaSummary",
      "sourceChannel": "sourceChannel",
      "externalCalendarProvider": "externalCalendarProvider",
      "externalCalendarEventId": "externalCalendarEventId",
      "calendarSyncState": "calendarSyncState",
      "dataScope": "dataScope",
      "dedupeKey": "dedupeKey",
      "ownerPersonId": "ownerPersonId",
      "matchedOrganizationId": "matchedOrganizationId",
      "matchedOpportunityId": "matchedOpportunityId",
      "sourceSystem": "sourceSystem",
      "sourceId": "sourceId",
      "sourceVersion": "sourceVersion",
      "occurredAt": "occurredAt",
      "confirmationState": "confirmationState"
    }
  },
  {
    "apiName": "SalesAssetSource",
    "objectType": "Asset",
    "function": "ReadSalesAssetSnapshot",
    "properties": {
      "id": "id",
      "name": "name",
      "assetKind": "assetKind",
      "version": "version",
      "reuseScope": "reuseScope",
      "status": "status",
      "canonicalRef": "canonicalRef",
      "description": "description",
      "sourceSystem": "sourceSystem",
      "sourceId": "sourceId",
      "sourceVersion": "sourceVersion",
      "occurredAt": "occurredAt",
      "confirmationState": "confirmationState"
    }
  },
  {
    "apiName": "FeishuTaskCompletionSource",
    "objectType": "FeishuTaskCompletionSignal",
    "function": "ReadFeishuTaskCompletionSignals",
    "properties": {
      "id": "id",
      "name": "name",
      "taskGuid": "taskGuid",
      "workItemId": "workItemId",
      "eventDigest": "eventDigest"
    }
  }
];

export const decisionMachinery = {
  "states": [
    {
      "name": "pending",
      "dwellSeconds": 259200
    },
    {
      "name": "decided",
      "dwellSeconds": 2592000
    },
    {
      "name": "superseded",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "pending",
      "action": "RecordDecision"
    },
    {
      "from": null,
      "to": "pending",
      "action": "TriageBlockedCommitment"
    },
    {
      "from": null,
      "to": "pending",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": null,
      "to": "pending",
      "action": "ProposeGrowthHypothesis"
    },
    {
      "from": "pending",
      "to": "decided",
      "action": "ResolveDecision",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "pending",
      "to": "superseded",
      "action": "ResolveDecision",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "decided",
      "to": "superseded",
      "action": "ResolveDecision",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "pending",
      "to": "decided",
      "action": "DismissCommunicationIntake",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "pending",
      "to": "pending",
      "action": "DismissCommunicationIntake",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "decided",
      "to": "decided",
      "action": "DismissCommunicationIntake",
      "execution": {
        "subject": "decision"
      }
    },
    {
      "from": "pending",
      "to": "decided",
      "action": "ProposeCommunicationIntakeConsultation"
    },
    {
      "from": "pending",
      "to": "pending",
      "action": "ProposeCommunicationIntakeConsultation"
    }
  ],
  "metrics": {
    "node": {
      "label": "决策事项数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "项",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 4,
          "color": "amber"
        },
        {
          "min": 8,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "决策流转次数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "次",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 3,
          "color": "amber"
        },
        {
          "min": 6,
          "color": "red"
        }
      ]
    }
  }
};

export const scheduleEventMachinery = {
  "states": [
    {
      "name": "tentative",
      "dwellSeconds": 43200
    },
    {
      "name": "confirmed",
      "dwellSeconds": 86400
    },
    {
      "name": "synced",
      "dwellSeconds": 604800
    },
    {
      "name": "completed",
      "terminal": true
    },
    {
      "name": "cancelled",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "tentative"
    },
    {
      "from": null,
      "to": "tentative",
      "action": "ProposeCommunicationIntakeConsultation"
    },
    {
      "from": null,
      "to": "confirmed"
    },
    {
      "from": "tentative",
      "to": "synced"
    },
    {
      "from": "confirmed",
      "to": "synced"
    },
    {
      "from": "tentative",
      "to": "synced",
      "action": "RecordScheduleObservation"
    },
    {
      "from": "confirmed",
      "to": "synced",
      "action": "RecordScheduleObservation"
    },
    {
      "from": "synced",
      "to": "synced",
      "action": "RecordScheduleObservation"
    },
    {
      "from": "tentative",
      "to": "confirmed",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "tentative",
      "to": "synced",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "tentative",
      "to": "completed",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "tentative",
      "to": "cancelled",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "confirmed",
      "to": "synced",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "confirmed",
      "to": "completed",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "confirmed",
      "to": "cancelled",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "synced",
      "to": "completed",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    },
    {
      "from": "synced",
      "to": "cancelled",
      "action": "UpdateScheduleEventStatus",
      "execution": {
        "subject": "scheduleEvent"
      }
    }
  ],
  "metrics": {
    "node": {
      "label": "公司行程数量",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "项",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 5,
          "color": "amber"
        },
        {
          "min": 15,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "行程状态流转次数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "次",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 5,
          "color": "amber"
        },
        {
          "min": 15,
          "color": "red"
        }
      ]
    }
  }
};

export const externalDispatchMachinery = {
  "states": [
    {
      "name": "draft",
      "dwellSeconds": 43200
    },
    {
      "name": "pending_approval",
      "dwellSeconds": 86400
    },
    {
      "name": "approved",
      "dwellSeconds": 3600
    },
    {
      "name": "queued",
      "dwellSeconds": 1800
    },
    {
      "name": "dispatched",
      "terminal": true
    },
    {
      "name": "failed",
      "terminal": true
    },
    {
      "name": "rejected",
      "terminal": true
    },
    {
      "name": "cancelled",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "draft",
      "action": "StageExternalDispatch"
    },
    {
      "from": null,
      "to": "queued",
      "action": "RequestSelfExternalAction"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "StageExternalDispatch"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "ProposeOutreachFollowUp"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "ProposeTailoredSalesCollateral"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "ProposePostMeetingFollowThrough"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "ProposeExternalDistribution"
    },
    {
      "from": null,
      "to": "pending_approval",
      "action": "RequestScheduleEventReschedule"
    },
    {
      "from": null,
      "to": "queued",
      "action": "RequestScheduleEventReschedule"
    },
    {
      "from": "draft",
      "to": "draft",
      "action": "UpdateExternalDispatchDraft",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "draft",
      "to": "pending_approval",
      "action": "UpdateExternalDispatchDraft",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "pending_approval",
      "to": "pending_approval",
      "action": "UpdateExternalDispatchDraft",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "draft",
      "to": "cancelled",
      "action": "RejectExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "draft",
      "to": "cancelled",
      "action": "CancelSalesCollateralRequest"
    },
    {
      "from": "pending_approval",
      "to": "cancelled",
      "action": "CancelSalesCollateralRequest"
    },
    {
      "from": "pending_approval",
      "to": "approved",
      "action": "ApproveExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "pending_approval",
      "to": "rejected",
      "action": "RejectExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "pending_approval",
      "to": "cancelled",
      "action": "RejectExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "draft",
      "to": "rejected",
      "action": "RejectExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "approved",
      "to": "queued",
      "action": "ExecuteApprovedExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "approved",
      "to": "cancelled",
      "action": "RejectExternalDispatch",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "queued",
      "to": "dispatched",
      "action": "RecordExternalDispatchReceipt",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "queued",
      "to": "failed",
      "action": "RecordExternalDispatchReceipt",
      "execution": {
        "subject": "dispatch"
      }
    },
    {
      "from": "queued",
      "to": "cancelled",
      "action": "RecordExternalDispatchReceipt",
      "execution": {
        "subject": "dispatch"
      }
    }
  ],
  "metrics": {
    "node": {
      "label": "外部受控动作数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "次",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 5,
          "color": "amber"
        },
        {
          "min": 15,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "外部动作流转次数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "次",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 5,
          "color": "amber"
        },
        {
          "min": 15,
          "color": "red"
        }
      ]
    }
  }
};

export const commercialMilestoneMachinery = {
  "states": [
    {
      "name": "scheduled",
      "dwellSeconds": 1209600
    },
    {
      "name": "trigger_met",
      "dwellSeconds": 432000
    },
    {
      "name": "invoiced",
      "dwellSeconds": 1296000
    },
    {
      "name": "paid",
      "terminal": true
    },
    {
      "name": "disputed",
      "dwellSeconds": 259200
    },
    {
      "name": "waived",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "scheduled",
      "action": "RecordCommercialMilestone"
    },
    {
      "from": "scheduled",
      "to": "trigger_met",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone",
        "requires": [
          {
            "process": "CommitmentStateLog",
            "link": "commitment",
            "states": [
              "fulfilled"
            ],
            "match": "all"
          }
        ]
      }
    },
    {
      "from": "scheduled",
      "to": "disputed",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "scheduled",
      "to": "waived",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "trigger_met",
      "to": "invoiced",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone",
        "requires": [
          {
            "process": "CommitmentStateLog",
            "link": "commitment",
            "states": [
              "fulfilled"
            ],
            "match": "all"
          }
        ]
      }
    },
    {
      "from": "trigger_met",
      "to": "disputed",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "trigger_met",
      "to": "waived",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "invoiced",
      "to": "paid",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone",
        "requires": [
          {
            "process": "CommitmentStateLog",
            "link": "commitment",
            "states": [
              "fulfilled"
            ],
            "match": "all"
          }
        ]
      }
    },
    {
      "from": "invoiced",
      "to": "disputed",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "invoiced",
      "to": "waived",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    },
    {
      "from": "disputed",
      "to": "trigger_met",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone",
        "requires": [
          {
            "process": "CommitmentStateLog",
            "link": "commitment",
            "states": [
              "fulfilled"
            ],
            "match": "all"
          }
        ]
      }
    },
    {
      "from": "disputed",
      "to": "invoiced",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone",
        "requires": [
          {
            "process": "CommitmentStateLog",
            "link": "commitment",
            "states": [
              "fulfilled"
            ],
            "match": "all"
          }
        ]
      }
    },
    {
      "from": "disputed",
      "to": "waived",
      "action": "AdvanceCommercialMilestone",
      "execution": {
        "subject": "milestone"
      }
    }
  ],
  "metrics": {
    "node": {
      "label": "商业节点金额",
      "aggregation": {
        "op": "sum",
        "property": "amount"
      },
      "decimals": 0,
      "unit": "USD",
      "colors": [
        {
          "min": 0,
          "color": "amber"
        },
        {
          "min": 20000,
          "color": "green"
        },
        {
          "min": 250000,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "结算流转次数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "次",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 3,
          "color": "amber"
        },
        {
          "min": 8,
          "color": "red"
        }
      ]
    }
  }
};

const WORK_ITEM_OPEN_STATUSES = ['todo', 'in_progress', 'blocked'];
const WORK_ITEM_ALL_STATUSES = [...WORK_ITEM_OPEN_STATUSES, 'done', 'cancelled'];

export const workItemMachinery = {
  "states": [
    { "name": "todo", "dwellSeconds": 259200 },
    { "name": "in_progress", "dwellSeconds": 432000 },
    { "name": "blocked", "dwellSeconds": 172800 },
    { "name": "done", "terminal": true },
    { "name": "cancelled", "terminal": true }
  ],
  "transitions": [
    ...WORK_ITEM_OPEN_STATUSES.map(to => ({ from: null, to, action: "RecordWorkItem" })),
    { from: null, to: "done", action: "RecordWorkItem" },
    { from: null, to: "todo", action: "ProposeCommunicationIntakeConsultation" },
    { from: null, to: "in_progress", action: "TriageBlockedCommitment" },
    { from: null, to: "todo", action: "RunOpportunityQualificationPlaybook" },
    ...WORK_ITEM_OPEN_STATUSES.flatMap(from =>
      WORK_ITEM_ALL_STATUSES.map(to => ({
        from,
        to,
        action: "UpdateWorkItemStatus",
        execution: { subject: "workItem" },
      })),
    ),
    ...WORK_ITEM_OPEN_STATUSES.map(from => ({
      from,
      to: "done",
      action: "ApplyFeishuTaskCompletion",
      execution: { subject: "workItem" },
    })),
    ...WORK_ITEM_OPEN_STATUSES.map(from => ({
      from,
      to: "done",
      action: "ReconcileFeishuTaskCompletionSignal",
    })),
  ],
  "metrics": {
    "node": {
      "label": "工作项数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "项",
      "colors": [{ "min": 0, "color": "green" }, { "min": 10, "color": "amber" }, { "min": 30, "color": "red" }]
    },
    "edge": {
      "label": "工作项流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 10, "color": "amber" }, { "min": 30, "color": "red" }]
    }
  }
};

export const dependencyMachinery = {
  "states": [
    { "name": "active", "dwellSeconds": 259200 },
    { "name": "resolved", "terminal": true },
    { "name": "waived", "terminal": true }
  ],
  "transitions": [
    { "from": null, "to": "active", "action": "RecordDependency" },
    { "from": "active", "to": "resolved", "action": "ResolveDependency", "execution": { "subject": "dependency" } },
    { "from": "active", "to": "waived", "action": "ResolveDependency", "execution": { "subject": "dependency" } },
    { "from": null, "to": "active", "action": "HandleSeoIndexRegression" },
    { "from": "active", "to": "active", "action": "HandleSeoIndexRegression" },
    { "from": "resolved", "to": "active", "action": "HandleSeoIndexRegression" },
    { "from": "active", "to": "resolved", "action": "HandleSeoIndexRegression" },
    { "from": null, "to": "active", "action": "HandleSeoPipelineAuthStale" },
    { "from": "active", "to": "active", "action": "HandleSeoPipelineAuthStale" },
    { "from": "resolved", "to": "active", "action": "HandleSeoPipelineAuthStale" }
  ],
  "metrics": {
    "node": {
      "label": "外部依赖数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "项",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    },
    "edge": {
      "label": "依赖解除次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    }
  }
};

const ASSET_ACTIVE_STATUSES = ['active', 'beta', 'deprecated'];
const ASSET_ALL_STATUSES = [...ASSET_ACTIVE_STATUSES, 'archived'];

export const assetMachinery = {
  "states": [
    { "name": "active", "dwellSeconds": 7776000 },
    { "name": "beta", "dwellSeconds": 2592000 },
    { "name": "deprecated", "dwellSeconds": 2592000 },
    { "name": "archived", "terminal": true }
  ],
  "transitions": [
    ...ASSET_ALL_STATUSES.map(to => ({ from: null, to })),
    ...ASSET_ACTIVE_STATUSES.map(to => ({ from: null, to, action: "RegisterAsset" })),
    ...ASSET_ACTIVE_STATUSES.flatMap(from =>
      ASSET_ALL_STATUSES.map(to => ({
        from,
        to,
        action: "UpdateAsset",
        execution: { subject: "asset" },
      })),
    ),
  ],
  "metrics": {
    "node": {
      "label": "自研与交付资产数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "项",
      "colors": [{ "min": 0, "color": "green" }, { "min": 15, "color": "amber" }, { "min": 40, "color": "red" }]
    },
    "edge": {
      "label": "资产状态流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 20, "color": "red" }]
    }
  }
};
