// ===========================================================================
// MDNCompany v0.7.2 — Delivery Governance & Federated Reporting Module
// ObjectTypes: Project, Commitment, AcceptanceCriterion,
//              DeliverableVersion, AcceptanceReview, ProjectSummary
// ===========================================================================

export const deliveryObjectTypes = [
  {
    "apiName": "Project",
    "displayName": "项目",
    "description": "有明确目标、归属边界、业务所有者和主负责人的工作范围",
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
        "description": "项目类别",
        "schema": {
          "type": "string",
          "enum": [
            "client_delivery",
            "owned_product",
            "internal_initiative"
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
          "group": "classification"
        }
      },
      "objective": {
        "description": "目标",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "summary"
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
            "kind": "security",
            "name": "row-policy-attribute"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "security",
          "group": "governance"
        }
      },
      "ipReusePolicy": {
        "description": "IP 复用策略",
        "schema": {
          "type": "string",
          "enum": [
            "company_reusable",
            "client_exclusive",
            "joint_licensed",
            "open_source",
            "undetermined"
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
          "group": "governance"
        }
      },
      "commercialStage": {
        "description": "商务阶段",
        "schema": {
          "type": "string",
          "enum": [
            "uncontracted",
            "discussion",
            "scoping",
            "contracted",
            "amendment",
            "closed"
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
      "deliveryStage": {
        "description": "实施交付阶段",
        "schema": {
          "type": "string",
          "enum": [
            "not_started",
            "in_progress",
            "waiting_client",
            "blocked",
            "handover",
            "delivered",
            "paused",
            "cancelled"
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
          "group": "delivery"
        }
      },
      "deploymentStage": {
        "description": "部署阶段",
        "schema": {
          "type": "string",
          "enum": [
            "not_applicable",
            "staging",
            "pilot",
            "production",
            "retired"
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
          "group": "delivery"
        }
      },
      "acceptanceStage": {
        "description": "验收阶段",
        "schema": {
          "type": "string",
          "enum": [
            "not_started",
            "pending_review",
            "partial",
            "accepted",
            "needs_changes"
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
          "group": "delivery"
        }
      },
      "billingStage": {
        "description": "款项阶段",
        "schema": {
          "type": "string",
          "enum": [
            "not_applicable",
            "unbilled",
            "invoiced",
            "partial_paid",
            "paid",
            "disputed"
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
          "group": "commercial"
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
        "name": "accountability"
      },
      {
        "kind": "security",
        "name": "row-policy-protected"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "delivery",
      "icon": "briefcase"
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
          "accountablePerson": "primaryOwnerPerson"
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
    },
    "classification": {
      "sensitivity": "CONFIDENTIAL",
      "compartments": [
        "client_delivery"
      ]
    }
  },
  {
    "apiName": "Commitment",
    "displayName": "承诺",
    "description": "对明确对象作出、有责任人和交付条件的承诺",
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
      "dueCondition": {
        "description": "日期或触发条件",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "schedule"
        }
      },
      "state": {
        "description": "承诺状态",
        "schema": {
          "type": "string",
          "enum": [
            "open",
            "in_review",
            "needs_changes",
            "fulfilled",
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
          "group": "delivery"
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
        "kind": "lifecycle",
        "name": "machinery-managed"
      },
      {
        "kind": "role",
        "name": "accountability"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "delivery",
      "icon": "check-circle"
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
    "apiName": "AcceptanceCriterion",
    "displayName": "验收标准",
    "description": "来自已确认范围、可用于判断交付版本的条件（支持 1:N 多项标准）",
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
      "requirement": {
        "description": "应验证的条件",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "delivery"
        }
      },
      "sourceSystem": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceSystem" },
      "sourceId": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceId" },
      "sourceVersion": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceVersion" },
      "occurredAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "occurredAt" },
      "recordedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "recordedAt" },
      "updatedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "updatedAt" },
      "confirmationState": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "confirmationState" }
    },
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "governance",
        "name": "acceptance-contract"
      }
    ],
    "renderHints": {
      "group": "delivery",
      "icon": "list-checks"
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
  },
  {
    "apiName": "DeliverableVersion",
    "displayName": "交付版本",
    "description": "带制品和版本标识的一次提交",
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
      "artifactRef": {
        "description": "制品引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "provenance",
            "name": "artifact-locator"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "delivery"
        }
      },
      "version": {
        "description": "制品版本",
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
          "group": "delivery"
        }
      },
      "submittedAgainstRevision": {
        "description": "提交时核对的承诺修订",
        "schema": {
          "type": "integer",
          "minimum": 1
        },
        "required": true,
        "format": {
          "kind": "number",
          "locale": "zh-CN",
          "maximumFractionDigits": 0
        },
        "typeClasses": [
          {
            "kind": "audit",
            "name": "revision-pin"
          }
        ],
        "renderHints": {
          "group": "governance"
        }
      },
      "sourceSystem": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceSystem" },
      "sourceId": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceId" },
      "sourceVersion": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceVersion" },
      "occurredAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "occurredAt" },
      "recordedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "recordedAt" },
      "updatedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "updatedAt" },
      "confirmationState": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "confirmationState" }
    },
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "group": "delivery",
      "icon": "package"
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
  },
  {
    "apiName": "AcceptanceReview",
    "displayName": "验收结论",
    "description": "授权人员依据约定标准对指定交付版本作出的结论",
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
      "result": {
        "description": "验收结论",
        "schema": {
          "type": "string",
          "enum": [
            "accepted",
            "needs_changes"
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
      "authorityBasis": {
        "description": "结论确认权的依据",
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
      "recordedBy": {
        "description": "登记结论的身份",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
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
      "sourceSystem": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceSystem" },
      "sourceId": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceId" },
      "sourceVersion": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "sourceVersion" },
      "occurredAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "occurredAt" },
      "recordedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "recordedAt" },
      "updatedAt": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "updatedAt" },
      "confirmationState": { "description": "Shared property", "schema": {}, "required": false, "sharedProperty": "confirmationState" }
    },
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      },
      {
        "kind": "governance",
        "name": "hitl-gated"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "delivery",
      "icon": "shield-check"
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
  },
  {
    "apiName": "ProjectSummary",
    "displayName": "项目摘要",
    "description": "来自独立项目本体获准发布的跨项目经营摘要",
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
      "sourceInstallation": {
        "description": "来源安装标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
        "renderHints": {
          "group": "provenance"
        }
      },
      "sourceOntology": {
        "description": "来源本体标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
        "renderHints": {
          "group": "provenance"
        }
      },
      "sourceObjectId": {
        "description": "来源对象标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
        "renderHints": {
          "group": "provenance"
        }
      },
      "summaryVersion": {
        "description": "摘要版本",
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
          "group": "federation"
        }
      },
      "occurredAt": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "occurredAt"
      },
      "disclosureLevel": {
        "description": "披露级别",
        "schema": {
          "type": "string",
          "enum": [
            "company_internal",
            "executive_only",
            "partner_shareable",
            "public"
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
          },
          {
            "kind": "security",
            "name": "row-policy-attribute"
          }
        ],
        "renderHints": {
          "prominent": true,
          "badge": true,
          "tone": "security",
          "group": "governance"
        }
      },
      "status": {
        "description": "摘要状态",
        "schema": {
          "type": "string",
          "enum": [
            "active",
            "stale",
            "revoked"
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
          "group": "federation"
        }
      },
      "summaryKind": {
        "description": "摘要类别",
        "schema": {
          "type": "string",
          "enum": [
            "milestone",
            "blocker",
            "risk",
            "release",
            "status_snapshot"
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
          "group": "federation"
        }
      },
      "summaryText": {
        "description": "摘要正文",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "summary"
        }
      },
      "expiresAt": {
        "description": "过期时间（须晚于 occurredAt）",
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
      "revocationReason": {
        "description": "撤销原因",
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
        "name": "federation"
      },
      {
        "kind": "security",
        "name": "row-policy-protected"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "federation",
      "icon": "file-text"
    },
    "interfaces": {
      "ProvenanceTracked": {
        "properties": {
          "sourceSystem": "sourceInstallation",
          "sourceId": "sourceObjectId",
          "sourceVersion": "summaryVersion",
          "occurredAt": "occurredAt",
          "recordedAt": "recordedAt",
          "updatedAt": "updatedAt",
          "confirmationState": "confirmationState"
        },
        "links": {},
        "actions": {}
      }
    },
    "classification": {
      "sensitivity": "CONFIDENTIAL",
      "compartments": [
        "executive_reporting"
      ]
    }
  }
];

export const deliveryLinkTypes = [
  {
    "apiName": "CommitmentProject",
    "description": "承诺归属项目",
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
      "type": "Commitment",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "commitments",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CriterionCommitment",
    "description": "承诺对应的已确认验收标准（1:N）",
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
      "type": "AcceptanceCriterion",
      "name": "commitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "criteria",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommitmentScopeEvidence",
    "description": "承诺的范围来源",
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
      "type": "Commitment",
      "name": "scopeEvidence",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "confirmedCommitment",
      "cardinality": "one"
    }
  },
  {
    "apiName": "CommitmentCurrentDelivery",
    "description": "承诺当前待验收或已验收的交付版本",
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
      "type": "Commitment",
      "name": "currentDelivery",
      "cardinality": "one"
    },
    "to": {
      "type": "DeliverableVersion",
      "name": "currentForCommitment",
      "cardinality": "one"
    }
  },
  {
    "apiName": "DeliveryCommitment",
    "description": "提交的版本对应承诺",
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
      "type": "DeliverableVersion",
      "name": "commitment",
      "cardinality": "one"
    },
    "to": {
      "type": "Commitment",
      "name": "deliveryVersions",
      "cardinality": "many"
    }
  },
  {
    "apiName": "DeliveryVerification",
    "description": "该版本的内部验证",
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
      "type": "DeliverableVersion",
      "name": "verification",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "verifiedDelivery",
      "cardinality": "one"
    }
  },
  {
    "apiName": "ReviewDelivery",
    "description": "结论只适用于对应提交版本",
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
      "type": "AcceptanceReview",
      "name": "delivery",
      "cardinality": "one"
    },
    "to": {
      "type": "DeliverableVersion",
      "name": "review",
      "cardinality": "one"
    }
  },
  {
    "apiName": "ReviewCriterion",
    "description": "作出结论采用的标准",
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
      "type": "AcceptanceReview",
      "name": "criterion",
      "cardinality": "one"
    },
    "to": {
      "type": "AcceptanceCriterion",
      "name": "reviews",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ReviewEvidence",
    "description": "确认结论的来源",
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
      "type": "AcceptanceReview",
      "name": "decisionEvidence",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "recordedReview",
      "cardinality": "one"
    }
  },
  {
    "apiName": "ProjectOrganization",
    "description": "项目关联委托组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "role",
        "name": "crm-relationship"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "crm"
    },
    "from": {
      "type": "Project",
      "name": "clientOrganization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "clientProjects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectOpportunity",
    "description": "项目来源商机",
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
      "type": "Project",
      "name": "originOpportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "projects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectSummaryProject",
    "description": "联邦摘要关联公司侧项目",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "federation"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "federation"
    },
    "from": {
      "type": "ProjectSummary",
      "name": "project",
      "cardinality": "one"
    },
    "to": {
      "type": "Project",
      "name": "summaries",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SummarySupersedes",
    "description": "新项目摘要指向其替代的旧摘要",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "federation"
      },
      {
        "kind": "role",
        "name": "lineage"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "federation"
    },
    "from": {
      "type": "ProjectSummary",
      "name": "supersedes",
      "cardinality": "one"
    },
    "to": {
      "type": "ProjectSummary",
      "name": "supersededBy",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectSummaryEvidence",
    "description": "项目摘要关联来源证据对象",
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
      "type": "ProjectSummary",
      "name": "evidence",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "projectSummaries",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectBusinessOwnerOrg",
    "description": "项目业务所有者规范组织",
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
      "type": "Project",
      "name": "businessOwnerOrg",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "ownedProjects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectPrimaryOwnerPerson",
    "description": "项目主负责人规范联系人",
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
      "type": "Project",
      "name": "primaryOwnerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedProjects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectCommissionerOrg",
    "description": "项目委托方规范组织",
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
      "type": "Project",
      "name": "commissionerOrg",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "commissionedProjects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ProjectExecutorOrg",
    "description": "项目执行方规范组织",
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
      "type": "Project",
      "name": "executorOrg",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "executedProjects",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommitmentOwnerPerson",
    "description": "承诺主负责人规范联系人",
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
      "type": "Commitment",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedCommitments",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommitmentRecipientOrg",
    "description": "承诺对象规范组织",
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
      "type": "Commitment",
      "name": "recipientOrg",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "receivedCommitments",
      "cardinality": "many"
    }
  },
  {
    "apiName": "ReviewReviewerPerson",
    "description": "验收结论作出人规范联系人",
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
      "type": "AcceptanceReview",
      "name": "reviewerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "acceptanceReviews",
      "cardinality": "many"
    }
  }
];

export const deliveryActionTypes = [
  {
    "apiName": "RegisterProject",
    "description": "登记明确的项目目标、规范组织/责任人链接与多维初始状态",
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
            "client_delivery",
            "owned_product",
            "internal_initiative"
          ]
        },
        "objective": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "businessOwnerOrg": {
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
        "primaryOwnerPerson": {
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
        "commissionerOrg": {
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
        "executorOrg": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "ipReusePolicy": {
          "type": "string",
          "enum": [
            "company_reusable",
            "client_exclusive",
            "joint_licensed",
            "open_source",
            "undetermined"
          ]
        },
        "commercialStage": {
          "type": "string",
          "enum": [
            "uncontracted",
            "discussion",
            "scoping",
            "contracted",
            "amendment",
            "closed"
          ]
        },
        "deliveryStage": {
          "type": "string",
          "enum": [
            "not_started",
            "in_progress",
            "waiting_client",
            "blocked",
            "handover",
            "delivered",
            "paused",
            "cancelled"
          ]
        },
        "deploymentStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "staging",
            "pilot",
            "production",
            "retired"
          ]
        },
        "acceptanceStage": {
          "type": "string",
          "enum": [
            "not_started",
            "pending_review",
            "partial",
            "accepted",
            "needs_changes"
          ]
        },
        "billingStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "unbilled",
            "invoiced",
            "partial_paid",
            "paid",
            "disputed"
          ]
        },
        "clientOrganization": {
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
        "originOpportunity": {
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
        "objective",
        "businessOwnerOrg",
        "primaryOwnerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "businessOwnerOrg": "Organization",
      "primaryOwnerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RegisterProject"
  },
  {
    "apiName": "UpdateProjectDimensions",
    "description": "按维度独立更新项目归属链接与商务/实施/部署/验收/款项状态",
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "ipReusePolicy": {
          "type": "string",
          "enum": [
            "company_reusable",
            "client_exclusive",
            "joint_licensed",
            "open_source",
            "undetermined"
          ]
        },
        "commercialStage": {
          "type": "string",
          "enum": [
            "uncontracted",
            "discussion",
            "scoping",
            "contracted",
            "amendment",
            "closed"
          ]
        },
        "deliveryStage": {
          "type": "string",
          "enum": [
            "not_started",
            "in_progress",
            "waiting_client",
            "blocked",
            "handover",
            "delivered",
            "paused",
            "cancelled"
          ]
        },
        "deploymentStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "staging",
            "pilot",
            "production",
            "retired"
          ]
        },
        "acceptanceStage": {
          "type": "string",
          "enum": [
            "not_started",
            "pending_review",
            "partial",
            "accepted",
            "needs_changes"
          ]
        },
        "billingStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "unbilled",
            "invoiced",
            "partial_paid",
            "paid",
            "disputed"
          ]
        },
        "clientOrganization": {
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
        "originOpportunity": {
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
        "businessOwnerOrg": {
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
        "primaryOwnerPerson": {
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
        "commissionerOrg": {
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
        "executorOrg": {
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
        "project",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "project": "Project"
    },
    "submissionCriteria": [],
    "function": "UpdateProjectDimensions"
  },
  {
    "apiName": "RecordCommitment",
    "description": "登记已确认的承诺、规范责任人与承诺对象链接、初始验收标准和范围来源",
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
        "recipientOrg": {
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
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "criterion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "scopeEvidence": {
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
        "ownerPerson",
        "recipientOrg",
        "dueCondition",
        "criterion",
        "scopeEvidence"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "project": "Project",
      "ownerPerson": "Person",
      "recipientOrg": "Organization"
    },
    "submissionCriteria": [],
    "function": "RecordCommitment"
  },
  {
    "apiName": "AddAcceptanceCriterion",
    "description": "为未完结承诺追加额外的已确认验收标准（支持 1:N）",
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
        "requirement": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "commitment",
        "id",
        "name",
        "requirement"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "commitment": "Commitment"
    },
    "submissionCriteria": [
      {
        "function": "CanAddAcceptanceCriterion",
        "arguments": {
          "commitment": {
            "parameter": "commitment"
          }
        },
        "message": "已兑现的承诺不可再追加验收标准"
      }
    ],
    "function": "AddAcceptanceCriterion"
  },
  {
    "apiName": "UpdateCommitmentMetadata",
    "description": "更新未完结承诺的到期条件、规范责任人/承诺对象链接或确认状态",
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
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
        "recipientOrg": {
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
        "commitment",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "commitment": "Commitment"
    },
    "submissionCriteria": [
      {
        "function": "CanUpdateCommitmentMetadata",
        "arguments": {
          "commitment": {
            "parameter": "commitment"
          }
        },
        "message": "已兑现的承诺元数据已冻结，不可修改"
      }
    ],
    "function": "UpdateCommitmentMetadata"
  },
  {
    "apiName": "SubmitDeliverable",
    "description": "登记指定版本、内部验证证据并进入待验收",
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "version": {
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
        "artifactRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "verification": {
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
        "commitment",
        "expectedRevision",
        "version",
        "name",
        "artifactRef",
        "verification"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "commitment": "Commitment"
    },
    "submissionCriteria": [
      {
        "function": "CanSubmitDeliverable",
        "arguments": {
          "commitment": {
            "parameter": "commitment"
          }
        },
        "message": "承诺当前不可提交交付版本"
      }
    ],
    "function": "SubmitDeliverable"
  },
  {
    "apiName": "RecordAcceptance",
    "description": "登记已有的验收结论并更新承诺状态（强制绑定规范验收人 Person）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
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
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "delivery": {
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
        "result": {
          "type": "string",
          "enum": [
            "accepted",
            "needs_changes"
          ]
        },
        "reviewerPerson": {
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
        "authorityBasis": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "decisionEvidence": {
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
        },
        "criterion": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "AcceptanceCriterion"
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
        "commitment",
        "expectedRevision",
        "delivery",
        "result",
        "reviewerPerson",
        "authorityBasis",
        "decisionEvidence"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "commitment": "Commitment",
      "delivery": "DeliverableVersion",
      "reviewerPerson": "Person"
    },
    "submissionCriteria": [
      {
        "function": "CanRecordAcceptance",
        "arguments": {
          "commitment": {
            "parameter": "commitment"
          },
          "delivery": {
            "parameter": "delivery"
          },
          "decisionEvidence": {
            "parameter": "decisionEvidence"
          },
          "criterion": {
            "parameter": "criterion"
          }
        },
        "message": "验收需对应当前待验收版本、有效验收标准，并使用独立于内部验证的结论来源"
      }
    ],
    "function": "RecordAcceptance"
  },
  {
    "apiName": "PublishProjectSummary",
    "description": "接收独立项目本体获准发布的摘要（强制关联 Project 与新建来源 Evidence，支持同内容幂等重放）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "federation"
      },
      {
        "kind": "action-kind",
        "name": "registration"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "federation",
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
        "sourceInstallation": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceOntology": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceObjectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "summaryVersion": {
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
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        },
        "disclosureLevel": {
          "type": "string",
          "enum": [
            "company_internal",
            "executive_only",
            "partner_shareable",
            "public"
          ]
        },
        "evidence": {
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
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "summaryKind": {
          "type": "string",
          "enum": [
            "milestone",
            "blocker",
            "risk",
            "release",
            "status_snapshot"
          ]
        },
        "summaryText": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "expiresAt": {
          "type": "string",
          "format": "date-time"
        },
        "supersedes": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "sourceInstallation",
        "sourceOntology",
        "sourceObjectId",
        "summaryVersion",
        "name",
        "occurredAt",
        "disclosureLevel",
        "evidence"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "project": "Project"
    },
    "submissionCriteria": [
      {
        "function": "CanPublishProjectSummary",
        "arguments": {
          "project": {
            "parameter": "project"
          },
          "sourceInstallation": {
            "parameter": "sourceInstallation"
          },
          "sourceOntology": {
            "parameter": "sourceOntology"
          },
          "sourceObjectId": {
            "parameter": "sourceObjectId"
          },
          "summaryVersion": {
            "parameter": "summaryVersion"
          },
          "name": {
            "parameter": "name"
          },
          "occurredAt": {
            "parameter": "occurredAt"
          },
          "disclosureLevel": {
            "parameter": "disclosureLevel"
          },
          "evidence": {
            "parameter": "evidence"
          },
          "summaryKind": {
            "parameter": "summaryKind"
          },
          "summaryText": {
            "parameter": "summaryText"
          },
          "expiresAt": {
            "parameter": "expiresAt"
          },
          "supersedes": {
            "parameter": "supersedes"
          }
        },
        "message": "项目摘要校验失败：过期时间须晚于发生时间、引用对象须存在，且同一来源与版本禁止不同内容或证据篡改"
      }
    ],
    "function": "PublishProjectSummary"
  },
  {
    "apiName": "MarkProjectSummaryStale",
    "description": "将活动中的项目摘要标记为已过期或非最新",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "federation"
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
      "category": "federation",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "summary",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "summary": "ProjectSummary"
    },
    "submissionCriteria": [
      {
        "function": "CanMarkProjectSummaryStale",
        "arguments": {
          "summary": {
            "parameter": "summary"
          }
        },
        "message": "仅活动中的项目摘要可标记为已过期"
      }
    ],
    "function": "MarkProjectSummaryStale"
  },
  {
    "apiName": "RevokeProjectSummary",
    "description": "撤销已发布项目摘要（保留审计记录，终态不可复活）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "federation"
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
      "category": "federation",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "revocationReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "summary",
        "expectedRevision",
        "revocationReason"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "summary": "ProjectSummary"
    },
    "submissionCriteria": [
      {
        "function": "CanRevokeProjectSummary",
        "arguments": {
          "summary": {
            "parameter": "summary"
          }
        },
        "message": "该项目摘要已处于撤销终态，不可重复撤销"
      }
    ],
    "function": "RevokeProjectSummary"
  },
  {
    "apiName": "TriageBlockedCommitment",
    "description": "受阻或需整改承诺的动态分诊动作：自动沿链接读取关联 Project 与负责人（CommitmentOwnerPerson / ProjectPrimaryOwnerPerson），使用 ctx.now 动态创建整改 WorkItem 与待决 Decision，避免静态写死项目与负责人。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "commitment": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Commitment"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "defaultProject": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Project"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "defaultOwnerPerson": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Person"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "triageReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "commitment"
      ]
    },
    "objectParameters": {
      "commitment": "Commitment"
    },
    "submissionCriteria": [],
    "function": "TriageBlockedCommitment"
  },
  {
    "apiName": "CancelCommitment",
    "description": "当客户取消需求、范围变更豁免或项目终止时，受控中止未完成承诺并记录可审计取消原因与可选治理决定",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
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
      "category": "delivery",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "commitment": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "reason": {
          "type": "string",
          "minLength": 4,
          "maxLength": 2000
        },
        "decision": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "commitment",
        "expectedRevision",
        "reason"
      ]
    },
    "objectParameters": {
      "commitment": "Commitment"
    },
    "submissionCriteria": [
      {
        "function": "CanCancelCommitment",
        "arguments": {
          "commitment": {
            "parameter": "commitment"
          },
          "decision": {
            "parameter": "decision"
          }
        },
        "message": "仅处于 open / in_review / needs_changes 的未终结承诺可取消，且若传入治理决定须处于 decided 状态"
      }
    ],
    "function": "CancelCommitment"
  }
];

export const deliveryFunctionTypes = [
  {
    "apiName": "RegisterProject",
    "description": "登记明确的项目目标、规范组织/责任人链接与多维初始状态",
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
            "client_delivery",
            "owned_product",
            "internal_initiative"
          ]
        },
        "objective": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "businessOwnerOrg": {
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
        "primaryOwnerPerson": {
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
        "commissionerOrg": {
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
        "executorOrg": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "ipReusePolicy": {
          "type": "string",
          "enum": [
            "company_reusable",
            "client_exclusive",
            "joint_licensed",
            "open_source",
            "undetermined"
          ]
        },
        "commercialStage": {
          "type": "string",
          "enum": [
            "uncontracted",
            "discussion",
            "scoping",
            "contracted",
            "amendment",
            "closed"
          ]
        },
        "deliveryStage": {
          "type": "string",
          "enum": [
            "not_started",
            "in_progress",
            "waiting_client",
            "blocked",
            "handover",
            "delivered",
            "paused",
            "cancelled"
          ]
        },
        "deploymentStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "staging",
            "pilot",
            "production",
            "retired"
          ]
        },
        "acceptanceStage": {
          "type": "string",
          "enum": [
            "not_started",
            "pending_review",
            "partial",
            "accepted",
            "needs_changes"
          ]
        },
        "billingStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "unbilled",
            "invoiced",
            "partial_paid",
            "paid",
            "disputed"
          ]
        },
        "clientOrganization": {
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
        "originOpportunity": {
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
        "objective",
        "businessOwnerOrg",
        "primaryOwnerPerson"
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
    "apiName": "UpdateProjectDimensions",
    "description": "按维度独立更新项目归属链接与商务/实施/部署/验收/款项状态",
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        },
        "ipReusePolicy": {
          "type": "string",
          "enum": [
            "company_reusable",
            "client_exclusive",
            "joint_licensed",
            "open_source",
            "undetermined"
          ]
        },
        "commercialStage": {
          "type": "string",
          "enum": [
            "uncontracted",
            "discussion",
            "scoping",
            "contracted",
            "amendment",
            "closed"
          ]
        },
        "deliveryStage": {
          "type": "string",
          "enum": [
            "not_started",
            "in_progress",
            "waiting_client",
            "blocked",
            "handover",
            "delivered",
            "paused",
            "cancelled"
          ]
        },
        "deploymentStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "staging",
            "pilot",
            "production",
            "retired"
          ]
        },
        "acceptanceStage": {
          "type": "string",
          "enum": [
            "not_started",
            "pending_review",
            "partial",
            "accepted",
            "needs_changes"
          ]
        },
        "billingStage": {
          "type": "string",
          "enum": [
            "not_applicable",
            "unbilled",
            "invoiced",
            "partial_paid",
            "paid",
            "disputed"
          ]
        },
        "clientOrganization": {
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
        "originOpportunity": {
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
        "businessOwnerOrg": {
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
        "primaryOwnerPerson": {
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
        "commissionerOrg": {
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
        "executorOrg": {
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
        "project",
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
    "apiName": "RecordCommitment",
    "description": "登记已确认的承诺、规范责任人与承诺对象链接、初始验收标准和范围来源",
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
        "recipientOrg": {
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
        "dueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "criterion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "scopeEvidence": {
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
        "ownerPerson",
        "recipientOrg",
        "dueCondition",
        "criterion",
        "scopeEvidence"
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
    "apiName": "AddAcceptanceCriterion",
    "description": "为未完结承诺追加额外的已确认验收标准（支持 1:N）",
    "parameters": {
      "type": "object",
      "properties": {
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
        "requirement": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "commitment",
        "id",
        "name",
        "requirement"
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
    "apiName": "UpdateCommitmentMetadata",
    "description": "更新未完结承诺的到期条件、规范责任人/承诺对象链接或确认状态",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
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
        "recipientOrg": {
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
        "commitment",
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
    "apiName": "SubmitDeliverable",
    "description": "登记指定版本、内部验证证据并进入待验收",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "version": {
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
        "artifactRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "verification": {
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
        "commitment",
        "expectedRevision",
        "version",
        "name",
        "artifactRef",
        "verification"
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
    "apiName": "RecordAcceptance",
    "description": "登记已有的验收结论并更新承诺状态（强制绑定规范验收人 Person）",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "delivery": {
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
        "result": {
          "type": "string",
          "enum": [
            "accepted",
            "needs_changes"
          ]
        },
        "reviewerPerson": {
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
        "authorityBasis": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "decisionEvidence": {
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
        },
        "criterion": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "AcceptanceCriterion"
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
        "commitment",
        "expectedRevision",
        "delivery",
        "result",
        "reviewerPerson",
        "authorityBasis",
        "decisionEvidence"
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
    "apiName": "PublishProjectSummary",
    "description": "接收独立项目本体获准发布的摘要（强制关联 Project 与新建来源 Evidence，支持同内容幂等重放）",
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
        "sourceInstallation": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceOntology": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceObjectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "summaryVersion": {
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
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        },
        "disclosureLevel": {
          "type": "string",
          "enum": [
            "company_internal",
            "executive_only",
            "partner_shareable",
            "public"
          ]
        },
        "evidence": {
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
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "summaryKind": {
          "type": "string",
          "enum": [
            "milestone",
            "blocker",
            "risk",
            "release",
            "status_snapshot"
          ]
        },
        "summaryText": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "expiresAt": {
          "type": "string",
          "format": "date-time"
        },
        "supersedes": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "sourceInstallation",
        "sourceOntology",
        "sourceObjectId",
        "summaryVersion",
        "name",
        "occurredAt",
        "disclosureLevel",
        "evidence"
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
    "apiName": "MarkProjectSummaryStale",
    "description": "将活动中的项目摘要标记为已过期或非最新",
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "summary",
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
    "apiName": "RevokeProjectSummary",
    "description": "撤销已发布项目摘要（保留审计记录，终态不可复活）",
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "revocationReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "summary",
        "expectedRevision",
        "revocationReason"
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
    "apiName": "CanSubmitDeliverable",
    "description": "当前承诺允许提交",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "commitment"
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
    "apiName": "CanRecordAcceptance",
    "description": "结论绑定当前交付版本、隶属本承诺的验收标准，且提供独立于内部验证的验收来源",
    "parameters": {
      "type": "object",
      "properties": {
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
        "delivery": {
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
        "decisionEvidence": {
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
        },
        "criterion": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "AcceptanceCriterion"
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
        "commitment",
        "delivery",
        "decisionEvidence"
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
    "apiName": "CanAddAcceptanceCriterion",
    "description": "仅未完结承诺可追加验收标准",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "commitment"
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
    "apiName": "CanUpdateCommitmentMetadata",
    "description": "仅未完结承诺可修改元数据",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "commitment"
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
    "apiName": "CanPublishProjectSummary",
    "description": "校验过期时间晚于发生时间、引用对象存在，并按四元组与关联证据实现同内容幂等/异内容 409 防篡改",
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
        "sourceInstallation": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceOntology": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "sourceObjectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "summaryVersion": {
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
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        },
        "disclosureLevel": {
          "type": "string",
          "enum": [
            "company_internal",
            "executive_only",
            "partner_shareable",
            "public"
          ]
        },
        "evidence": {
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
        },
        "summaryKind": {
          "type": "string",
          "enum": [
            "milestone",
            "blocker",
            "risk",
            "release",
            "status_snapshot"
          ]
        },
        "summaryText": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "expiresAt": {
          "type": "string",
          "format": "date-time"
        },
        "supersedes": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "project",
        "sourceInstallation",
        "sourceOntology",
        "sourceObjectId",
        "summaryVersion",
        "name",
        "occurredAt",
        "disclosureLevel",
        "evidence"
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
    "apiName": "CanMarkProjectSummaryStale",
    "description": "仅活动中的项目摘要可标记为过期",
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "summary"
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
    "apiName": "CanRevokeProjectSummary",
    "description": "已撤销摘要为终态，不可重复撤销",
    "parameters": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "ProjectSummary"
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
        "summary"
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
    "apiName": "ListAttentionCommitments",
    "description": "经营首页问题 2：批量查询未兑现且受阻塞或临近到期的承诺及阻塞明细",
    "parameters": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "withinDays": {
          "type": "integer",
          "minimum": 1,
          "maximum": 365
        },
        "referenceTime": {
          "type": "string",
          "format": "date-time"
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
    "apiName": "TriageBlockedCommitment",
    "description": "执行受阻承诺分诊：沿图谱解析关联项目与负责人，按 ctx.now 动态创建专项修复 WorkItem 与裁定 Decision。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "commitment": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Commitment"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "defaultProject": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Project"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "defaultOwnerPerson": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Person"
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ]
        },
        "triageReason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "commitment"
      ]
    },
    "returns": {
      "type": "object",
      "properties": {
        "commitmentId": {
          "type": "string"
        },
        "projectId": {
          "type": [
            "string",
            "null"
          ]
        },
        "ownerPersonId": {
          "type": [
            "string",
            "null"
          ]
        },
        "workItemId": {
          "type": "string"
        },
        "decisionId": {
          "type": "string"
        },
        "occurredAt": {
          "type": "string"
        }
      }
    },
    "edits": true,
    "dependencies": {
      "objectTypes": [
        "Commitment",
        "Project",
        "Person",
        "WorkItem",
        "Decision"
      ],
      "linkTypes": [
        "CommitmentProject",
        "CommitmentOwnerPerson",
        "ProjectPrimaryOwnerPerson",
        "WorkItemProject",
        "WorkItemOwnerPerson",
        "WorkItemCommitment",
        "DecisionProject",
        "DecisionDeciderPerson"
      ]
    }
  },
  {
    "apiName": "CancelCommitment",
    "description": "受控取消未完成承诺并记录审计原因",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "commitment": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "reason": {
          "type": "string",
          "minLength": 4,
          "maxLength": 2000
        },
        "decision": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "commitment",
        "expectedRevision",
        "reason"
      ]
    },
    "returns": {
      "type": "object",
      "additionalProperties": false,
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
      ]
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
    "apiName": "CanCancelCommitment",
    "description": "校验承诺尚未终结（非 fulfilled / cancelled）且可选关联治理决定已定案",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "commitment": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "decision": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "commitment"
      ]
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
  }
];

export const commitmentMachinery = {
  "states": [
    {
      "name": "open",
      "dwellSeconds": 604800
    },
    {
      "name": "in_review",
      "dwellSeconds": 259200
    },
    {
      "name": "needs_changes",
      "dwellSeconds": 172800
    },
    {
      "name": "fulfilled",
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
      "to": "open",
      "action": "RecordCommitment"
    },
    {
      "from": null,
      "to": "open",
      "action": "ProposeCommunicationIntakeConsultation"
    },
    {
      "from": "open",
      "to": "in_review",
      "action": "SubmitDeliverable",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "in_review",
      "to": "needs_changes",
      "action": "RecordAcceptance",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "needs_changes",
      "to": "in_review",
      "action": "SubmitDeliverable",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "in_review",
      "to": "fulfilled",
      "action": "RecordAcceptance",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "open",
      "to": "cancelled",
      "action": "CancelCommitment",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "in_review",
      "to": "cancelled",
      "action": "CancelCommitment",
      "execution": {
        "subject": "commitment"
      }
    },
    {
      "from": "needs_changes",
      "to": "cancelled",
      "action": "CancelCommitment",
      "execution": {
        "subject": "commitment"
      }
    }
  ],
  "subprocesses": [
    {
      "link": "commercialMilestones",
      "process": "CommercialMilestoneStatusLog"
    }
  ],
  "metrics": {
    "node": {
      "label": "阶段承诺数",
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
          "min": 3,
          "color": "amber"
        },
        {
          "min": 6,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "承诺流转次数",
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

const PROJECT_ACTIVE_STAGES = ['not_started', 'in_progress', 'waiting_client', 'blocked', 'handover', 'paused'];
const PROJECT_ALL_STAGES = [...PROJECT_ACTIVE_STAGES, 'delivered', 'cancelled'];

export const projectDeliveryStageMachinery = {
  "states": [
    { "name": "not_started", "dwellSeconds": 1209600 },
    { "name": "in_progress", "dwellSeconds": 2592000 },
    { "name": "waiting_client", "dwellSeconds": 604800 },
    { "name": "blocked", "dwellSeconds": 259200 },
    { "name": "handover", "dwellSeconds": 604800 },
    { "name": "paused", "dwellSeconds": 2592000 },
    { "name": "delivered", "terminal": true },
    { "name": "cancelled", "terminal": true }
  ],
  "transitions": [
    ...PROJECT_ALL_STAGES.map(to => ({ from: null, to, action: "RegisterProject" })),
    ...PROJECT_ACTIVE_STAGES.flatMap(from =>
      PROJECT_ALL_STAGES.map(to => ({
        from,
        to,
        action: "UpdateProjectDimensions",
      })),
    ),
  ],
  "metrics": {
    "node": {
      "label": "项目交付阶段数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "个",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    },
    "edge": {
      "label": "项目阶段流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    }
  }
};

export const projectSummaryMachinery = {
  "states": [
    { "name": "active", "dwellSeconds": 2592000 },
    { "name": "stale", "dwellSeconds": 604800 },
    { "name": "revoked", "terminal": true }
  ],
  "transitions": [
    { "from": null, "to": "active", "action": "PublishProjectSummary" },
    { "from": "active", "to": "stale", "action": "MarkProjectSummaryStale", "execution": { "subject": "summary" } },
    { "from": "stale", "to": "active", "action": "PublishProjectSummary" },
    { "from": "active", "to": "revoked", "action": "RevokeProjectSummary", "execution": { "subject": "summary" } },
    { "from": "stale", "to": "revoked", "action": "RevokeProjectSummary", "execution": { "subject": "summary" } }
  ],
  "metrics": {
    "node": {
      "label": "项目摘要数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "份",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    },
    "edge": {
      "label": "摘要状态流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 3, "color": "amber" }, { "min": 10, "color": "red" }]
    }
  }
};
