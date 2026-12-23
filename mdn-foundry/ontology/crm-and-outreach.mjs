// ===========================================================================
// MDNCompany v0.7.2 — CRM, Outreach & Sales Collateral Module
// ObjectTypes: Organization, Person, Opportunity, Evidence,
//              CommunicationIntake, OutreachThread, SalesCollateralRequest
// ===========================================================================

export const crmObjectTypes = [
  {
    "apiName": "Evidence",
    "displayName": "证据",
    "description": "与已知业务事实关联的可追溯来源引用",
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
      "leadProcessing": {
        "description": "商务信号处理状态",
        "schema": {
          "type": "string",
          "enum": [
            "pending",
            "applied"
          ]
        },
        "required": false
      },
      "salesFollowUp": {
        "description": "沟通中已确定的下一步",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false
      },
      "salesTargetRevision": {
        "description": "匹配时的商机修订号",
        "schema": {
          "type": "integer",
          "minimum": 1
        },
        "required": false
      },
      "salesFollowUpApplied": {
        "description": "已更新商机下一步",
        "schema": {
          "type": "boolean"
        },
        "required": false
      },
      "salesProjectKey": {
        "description": "已归户的项目键",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "required": false
      },
      "kind": {
        "description": "证据类别",
        "schema": {
          "type": "string",
          "enum": [
            "confirmed_scope",
            "internal_verification",
            "acceptance_decision",
            "outreach_activity",
            "delivery_dispatch",
            "poc_learning",
            "handover_drill",
            "project_summary_source",
            "billing_receipt",
            "meeting_minutes"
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
          "group": "provenance"
        }
      },
      "sourceRef": {
        "description": "来源定位",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "typeClasses": [
          {
            "kind": "provenance",
            "name": "source-locator"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "provenance"
        }
      },
      "sourceVersion": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "sourceVersion"
      },
      "occurredAt": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "occurredAt"
      },
      "recordedAt": {
        "description": "Shared property",
        "schema": {},
        "required": true,
        "sharedProperty": "recordedAt"
      },
      "updatedAt": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "updatedAt"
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
      "confirmationState": {
        "description": "Shared property",
        "schema": {},
        "required": false,
        "sharedProperty": "confirmationState"
      },
      "notes": {
        "description": "脱敏关键结论或说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "summary"
        },
        "classification": {
          "sensitivity": "INTERNAL",
          "compartments": []
        }
      },
      "meetingFollowThroughStatus": {
        "description": "客户会议纪要会后跟进闭环状态（pending/proposed/completed/skipped）",
        "schema": {
          "type": "string",
          "enum": [
            "pending",
            "proposed",
            "completed",
            "skipped"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "commercial",
          "badge": true
        }
      },
      "followThroughSummary": {
        "description": "会后跟进提案摘要（MDN 维护）",
        "schema": {
          "type": "string",
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "summary"
        },
        "classification": {
          "sensitivity": "INTERNAL",
          "compartments": []
        }
      },
      "matchedOrganizationId": {
        "description": "D1 Pipeline 会议妙记摄入时匹配的客户组织 Organization ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "evidence"
        }
      },
      "matchedOpportunityId": {
        "description": "D1 Pipeline 会议妙记摄入时匹配的商机 Opportunity ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "evidence"
        }
      }
    },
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
      "group": "governance",
      "icon": "file-check"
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
          "accountablePerson": "salesOwner"
        },
        "actions": {}
      }
    }
  },
  {
    "apiName": "Organization",
    "displayName": "组织",
    "description": "可作为客户、合作方、供应商、潜在客户或内部主体的机构",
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
      "orgRole": {
        "description": "组织角色",
        "schema": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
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
          "group": "crm"
        }
      },
      "legalName": {
        "description": "法定名称（人工/合同核实字段，来源同步严禁覆盖）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "typeClasses": [
          {
            "kind": "governance",
            "name": "user-wins-protected"
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "identity"
        }
      },
      "aliases": {
        "description": "别名列表",
        "schema": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 50
        },
        "required": false,
        "renderHints": {
          "group": "identity"
        }
      },
      "mergedAliases": {
        "description": "合并进本组织的其他组织名称（MDN 维护）",
        "schema": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 200
        },
        "required": false,
        "renderHints": {
          "group": "identity"
        }
      },
      "partnerType": {
        "description": "合作方类别",
        "schema": {
          "type": "string",
          "enum": [
            "channel",
            "delivery",
            "tech",
            "referral",
            "supplier",
            "other"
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
          "group": "crm"
        }
      },
      "customerStatus": {
        "description": "CRM 客户阶段状态",
        "schema": {
          "type": "string",
          "enum": [
            "target",
            "contacted",
            "proposal_sent",
            "negotiation",
            "signed",
            "paused",
            "disqualified",
            "churned"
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
          "group": "crm"
        }
      },
      "partnerStatus": {
        "description": "合作方推进状态",
        "schema": {
          "type": "string",
          "enum": [
            "discussing",
            "onboarding",
            "active",
            "paused",
            "terminated"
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
          "group": "crm"
        }
      },
      "industry": {
        "description": "所属行业",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "crm"
        }
      },
      "sourceChannel": {
        "description": "来源渠道",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "crm"
        }
      },
      "customerType": {
        "description": "客户类型",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "crm"
        }
      },
      "cooperationMode": {
        "description": "合作模式",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "crm"
        }
      },
      "notes": {
        "description": "非结构化备注（严禁堆砌结构化字段或敏感原文）",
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
        "name": "crm"
      },
      {
        "kind": "ingestion",
        "name": "datasource-backed"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "crm",
      "icon": "building"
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
    "apiName": "Person",
    "displayName": "联系人",
    "description": "参与商业协作或项目交付的自然人（支持 M:N 归属多个组织）",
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
      "roleTitle": {
        "description": "岗位或业务角色",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "crm"
        }
      },
      "personCategory": {
        "description": "结构化联系人关系分类（区分客户决策人/联系人、引荐人、潜在合伙或 FDE 团队成员、供应商、行业群友与招聘候选人）",
        "schema": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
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
          "group": "crm"
        }
      },
      "mergedAliases": {
        "description": "归并联系人的历史名称或跨渠道昵称清单（MDN 维护）",
        "schema": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 500
          },
          "maxItems": 200
        },
        "required": false,
        "renderHints": {
          "group": "crm"
        }
      },
      "contactValidity": {
        "description": "联系可达性",
        "schema": {
          "type": "string",
          "enum": [
            "reachable",
            "pending"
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
          "group": "crm"
        }
      },
      "channelRef": {
        "description": "脱敏渠道引用",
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
          "group": "crm",
          "sensitive": true
        },
        "classification": {
          "sensitivity": "CONFIDENTIAL",
          "compartments": [
            "contact_pii"
          ]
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
        "name": "crm"
      },
      {
        "kind": "ingestion",
        "name": "datasource-backed"
      },
      {
        "kind": "security",
        "name": "property-redacted"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "crm",
      "icon": "user"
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
    "apiName": "Opportunity",
    "displayName": "商机",
    "description": "有出处、责任人和下一步推进计划的潜在商业合作",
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
      "stage": {
        "description": "商机阶段",
        "schema": {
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
      "opportunityType": {
        "description": "商机类别",
        "schema": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "recruiting",
            "financing",
            "channel",
            "research"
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
      "amount": {
        "description": "预计金额（配合 ISO 4217 currency 使用）",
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
          }
        ],
        "renderHints": {
          "prominent": true,
          "group": "commercial",
          "sensitive": false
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
      "pricingStatus": {
        "description": "报价状态",
        "schema": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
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
      "winRate": {
        "description": "预计赢单率（0-100）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "required": false,
        "format": {
          "kind": "number",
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
            "name": "win-rate"
          }
        ],
        "renderHints": {
          "prominent": true,
          "unit": "%",
          "group": "commercial"
        }
      },
      "salesFollowUpOwned": {
        "description": "由商务信号自动化维护下一步",
        "schema": {
          "type": "boolean"
        },
        "required": false
      },
      "nextAction": {
        "description": "下一步动作",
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
      "nextActionDue": {
        "description": "下一步目标日期或条件",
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
      "pipelineTrack": {
        "description": "商机业务轨道：client_sales（B2B 客户销售）/ partner_ecosystem（生态伙伴）/ fundraising_vc（融资投资人）/ internal_other（非商机归档）",
        "schema": {
          "type": "string",
          "enum": [
            "client_sales",
            "partner_ecosystem",
            "fundraising_vc",
            "talent_recruiting",
            "internal_other"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "commercial",
          "badge": true
        }
      },
      "lastMlComputeInvocationId": {
        "description": "最近一次调用 crm_opportunity_priority_scorer 产生的 Foundry ComputeInvocation UUID（用于串联 record_compute_outcome）",
        "schema": {
          "type": "string",
          "pattern": "^[0-9a-fA-F-]{36}$"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlPriorityScore": {
        "description": "冷启动商机推进优先级评分（0–100，基于真实 OutreachThread 与商业互动校准）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlEngagementProb": {
        "description": "校准后的商机互动/推进倾向概率（0–1，冷启动阶段非成交胜率）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlCommercialSegment": {
        "description": "商机口径分层（明确隔离历史 BOSS 面试失利与招聘通道记录）",
        "schema": {
          "type": "string",
          "enum": [
            "b2b_commercial",
            "historical_boss_interview_lost",
            "historical_interview_lost",
            "recruiting_pipeline"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring",
          "badge": true
        }
      },
      "mlModelArtifactDigest": {
        "description": "产生最近一次 ML 评分的不可变模型产物 SHA-256 摘要",
        "schema": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlScoredAt": {
        "description": "最近一次 ML 评分时间戳（ISO-8601）",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      }
    },
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "domain",
        "name": "commercial"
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
      "group": "crm",
      "icon": "trending-up"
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
    "apiName": "CommunicationIntake",
    "displayName": "沟通线索摄入单",
    "description": "跨渠道脱敏沟通线索摄入与本体自动分诊载体（归档噪音 / 派发商务信号 / 升级待决事项）",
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
      "channel": {
        "description": "来源沟通渠道",
        "schema": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail"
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
          "group": "intake"
        }
      },
      "triageState": {
        "description": "本体自动分诊状态",
        "schema": {
          "type": "string",
          "enum": [
            "ingested",
            "signal_submitted",
            "decision_escalated",
            "archived_noise"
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
          "group": "intake"
        }
      },
      "relationshipClass": {
        "description": "沟通对象关系类别",
        "schema": {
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
          "group": "intake"
        }
      },
      "sellerSide": {
        "description": "是否为卖方商务角色",
        "schema": {
          "type": "boolean"
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "intake"
        }
      },
      "actionableSales": {
        "description": "是否包含可推进商机信号",
        "schema": {
          "type": "boolean"
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "intake"
        }
      },
      "confidence": {
        "description": "分类置信度（0-100）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "required": true,
        "format": {
          "kind": "number",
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
            "name": "confidence"
          }
        ],
        "renderHints": {
          "prominent": true,
          "unit": "%",
          "group": "intake"
        }
      },
      "projectKey": {
        "description": "项目归户稳定键",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "required": true,
        "renderHints": {
          "group": "intake"
        }
      },
      "peerLabel": {
        "description": "脱敏对方或群组显示标签",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "intake"
        }
      },
      "peerFingerprint": {
        "description": "对方身份脱敏指纹",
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
      "topicSummary": {
        "description": "脱敏一句话业务摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "intake"
        },
        "classification": {
          "sensitivity": "INTERNAL",
          "compartments": []
        }
      },
      "classifierMode": {
        "description": "分类器判定模式",
        "schema": {
          "type": "string",
          "enum": [
            "deterministic_rule",
            "override_rule",
            "jev_structured",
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
          "group": "intake"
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
      "proposedNextAction": {
        "description": "建议商机下一步动作（脱敏）",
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
      "targetOpportunityRevision": {
        "description": "匹配时的目标商机修订号",
        "schema": {
          "type": "integer",
          "minimum": 1
        },
        "required": false,
        "renderHints": {
          "group": "provenance"
        }
      },
      "triageReason": {
        "description": "采集侧分类依据说明",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "triageOutcome": {
        "description": "本体分诊结果摘要（含可追踪业务对象回执 [回执:<ObjectType>:<ObjectId>]）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "intake"
        }
      },
      "resultObjectType": {
        "description": "分诊或会诊闭环产出的目标业务对象类型（Evidence / WorkItem / Commitment / SalesCollateralRequest / ScheduleEvent / Decision / Opportunity / none）",
        "schema": {
          "type": "string",
          "enum": [
            "Evidence",
            "WorkItem",
            "Commitment",
            "SalesCollateralRequest",
            "ScheduleEvent",
            "Decision",
            "Opportunity",
            "none"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "resultObjectId": {
        "description": "分诊或会诊闭环产出的目标业务对象 ID（全链路追踪回执）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "aipConsultationStatus": {
        "description": "AIP 认知会诊状态",
        "schema": {
          "type": "string",
          "enum": [
            "pending",
            "proposed",
            "approved",
            "dismissed"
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
          "group": "aip"
        }
      },
      "aipRecommendedDisposition": {
        "description": "AIP 会诊建议处置方向",
        "schema": {
          "type": "string",
          "enum": [
            "archive_noise",
            "submit_sales_signal",
            "keep_decision_pending",
            "escalate_delivery_issue",
            "create_work_item",
            "create_commitment",
            "request_collateral",
            "schedule_tentative"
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
          "group": "aip"
        }
      },
      "aipConsultationSummary": {
        "description": "AIP 会诊结论与依据（已脱敏）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "aip"
        }
      },
      "aipConfidence": {
        "description": "AIP 会诊置信度（0-100）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "required": false,
        "format": {
          "kind": "number",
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
            "name": "confidence"
          }
        ],
        "renderHints": {
          "prominent": false,
          "unit": "%",
          "group": "aip"
        }
      },
      "aipModel": {
        "description": "执行 AIP 会诊的模型标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "aip"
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
      "direction": {
        "description": "沟通方向（收件/发件/双向往来）",
        "schema": {
          "type": "string",
          "enum": [
            "inbound",
            "outbound",
            "bidirectional"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "intake",
          "badge": true
        }
      },
      "threadRef": {
        "description": "脱敏或规范化后的外联会话线程标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "lastOutboundAt": {
        "description": "该线程最近一次我方外发时间",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "group": "outreach"
        }
      },
      "lastInboundAt": {
        "description": "该线程最近一次对方回复时间",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "group": "outreach"
        }
      },
      "replyState": {
        "description": "线程回复状态",
        "schema": {
          "type": "string",
          "enum": [
            "awaiting_reply",
            "replied",
            "no_reply_needed",
            "bounced",
            "closed"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "outreach",
          "badge": true
        }
      },
      "collateralIntent": {
        "description": "识别到的客户资料/介绍/Pitch Deck 诉求意图",
        "schema": {
          "type": "string",
          "enum": [
            "none",
            "company_intro",
            "pitch_deck",
            "proposal_quote",
            "case_study"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "intake",
          "badge": true
        }
      },
      "ownerPersonId": {
        "description": "管道摄入时携带的责任人 Person ID（TriageCommunicationIntake 自动建链，默认 person-sonic）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "matchedOrganizationId": {
        "description": "管道摄入时经 EntityResolution 匹配到的客户组织 Organization ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "matchedOpportunityId": {
        "description": "管道摄入时关联的活跃商机 Opportunity ID",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "group": "intake"
        }
      },
      "lastMlComputeInvocationId": {
        "description": "最近一次调用 crm_intake_priority_scorer 产生的 Foundry ComputeInvocation UUID（用于串联 record_compute_outcome）",
        "schema": {
          "type": "string",
          "pattern": "^[0-9a-fA-F-]{36}$"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlPriorityScore": {
        "description": "商业优先级 ML 校准评分（0–100）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlCalibratedProbability": {
        "description": "商业优先级 Platt 校准概率（0–1）",
        "schema": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlRecommendedTriageLane": {
        "description": "ML 推荐分诊泳道",
        "schema": {
          "type": "string",
          "enum": [
            "priority_sales_signal",
            "human_consultation_review",
            "monitor_low_priority",
            "archive_noise"
          ]
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring",
          "badge": true
        }
      },
      "mlModelArtifactDigest": {
        "description": "产生最近一次 ML 评分的不可变模型产物 SHA-256 摘要",
        "schema": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "mlScoredAt": {
        "description": "最近一次 ML 评分时间戳（ISO-8601）",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "group": "ml_scoring"
        }
      },
      "peerRelation": {
        "description": "正交二维分类之一：对话方人际/商业关系定位（独立于单次消息意图）",
        "schema": {
          "type": "string",
          "enum": [
            "existing_client",
            "prospect_lead",
            "referrer",
            "partner_candidate",
            "vendor",
            "internal_team",
            "peer_community",
            "personal",
            "unknown"
          ]
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "badge": true,
          "group": "triage"
        }
      },
      "messageIntent": {
        "description": "正交二维分类之二：本次消息实质业务意图（避免因对方是线索/客户而把普通闲聊误判为商机）",
        "schema": {
          "type": "string",
          "enum": [
            "sales_inquiry",
            "delivery_issue",
            "partnership_discussion",
            "collateral_request",
            "scheduling",
            "casual_chat",
            "system_notification",
            "ads_spam",
            "unknown"
          ]
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "badge": true,
          "group": "triage"
        }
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
        "kind": "role",
        "name": "intake"
      },
      {
        "kind": "security",
        "name": "restricted-intake"
      }
    ],
    "renderHints": {
      "prominent": true,
      "group": "commercial",
      "icon": "inbox"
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
    "apiName": "OutreachThread",
    "displayName": "外联跟进线程",
    "description": "跨渠道外发信件与客户触达会话状态机，追踪发件后沉默周期、自动回信关联与多轮跟进节奏（D+3 / D+7 / D+14）",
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
      "channel": {
        "description": "外联渠道",
        "schema": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail"
          ]
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "badge": true,
          "group": "outreach"
        }
      },
      "threadRef": {
        "description": "渠道会话/邮件线程稳定引用键",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
        "renderHints": {
          "group": "outreach"
        }
      },
      "peerLabel": {
        "description": "脱敏后的对端称呼或机构标识",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "outreach"
        }
      },
      "peerFingerprint": {
        "description": "对端稳定脱敏指纹",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 120
        },
        "required": true,
        "renderHints": {
          "group": "outreach"
        }
      },
      "subject": {
        "description": "主题或沟通议题摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "group": "outreach"
        }
      },
      "direction": {
        "description": "最近沟通方向",
        "schema": {
          "type": "string",
          "enum": [
            "outbound",
            "inbound",
            "bidirectional"
          ]
        },
        "required": true,
        "renderHints": {
          "badge": true,
          "group": "outreach"
        }
      },
      "replyState": {
        "description": "外联回复与沉默跟进状态",
        "schema": {
          "type": "string",
          "enum": [
            "awaiting_reply",
            "follow_up_due",
            "follow_up_proposed",
            "follow_up_sent",
            "replied",
            "dormant",
            "bounced",
            "closed"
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
          "group": "outreach"
        }
      },
      "cadenceStage": {
        "description": "跟进节奏阶段（首封/D+1查收确认/D+3轻提醒/D+7案例价值/D+14换渠道或休眠）",
        "schema": {
          "type": "string",
          "enum": [
            "initial",
            "d1_receipt_check",
            "d3_nudge",
            "d7_value_add",
            "d14_channel_switch",
            "dormant",
            "completed"
          ]
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "badge": true,
          "group": "outreach"
        }
      },
      "lastOutboundAt": {
        "description": "最近一次我方外发时间",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "outreach"
        }
      },
      "lastInboundAt": {
        "description": "最近一次对方回复时间",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "outreach"
        }
      },
      "followUpAttemptCount": {
        "description": "已执行催跟轮次",
        "schema": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20
        },
        "required": true,
        "renderHints": {
          "group": "outreach"
        }
      },
      "nextFollowUpAt": {
        "description": "下次沉默扫描触发时间",
        "schema": {
          "type": "string",
          "format": "date-time"
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "outreach"
        }
      },
      "lastMessageSummary": {
        "description": "最近一条已脱敏消息摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "required": false,
        "renderHints": {
          "group": "outreach"
        }
      },
      "followUpStrategySummary": {
        "description": "AIP 生成的跟进策略与话术理由摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "required": false,
        "renderHints": {
          "group": "outreach"
        }
      },
      "targetRecipientHint": {
        "description": "外发通道投递目标标识（仅受控内部使用，用于组装 ExternalDispatch 草稿）",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "required": false,
        "renderHints": {
          "group": "outreach"
        }
      },
      "dataScope": {
        "description": "数据披露边界",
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
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "outreach-thread"
      }
    ],
    "renderHints": {
      "group": "commercial",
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
    "apiName": "SalesCollateralRequest",
    "displayName": "定制销售物料/Pitch Deck 需求单",
    "description": "跟踪客户索要公司介绍、能力单页、行业方案或定制 Pitch Deck 的自动化生成、DeliverableVersion 登记、Scenario 审阅与外发闭环",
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
      "collateralKind": {
        "description": "所需销售物料类型",
        "schema": {
          "type": "string",
          "enum": [
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "required": true,
        "renderHints": {
          "prominent": true,
          "badge": true,
          "group": "commercial"
        }
      },
      "status": {
        "description": "定制物料制作与审批外发状态",
        "schema": {
          "type": "string",
          "enum": [
            "requested",
            "generating",
            "proposed",
            "approved",
            "delivered",
            "rejected"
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
      "targetIndustry": {
        "description": "目标客户所属行业/赛道",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "commercial"
        }
      },
      "painPointsSummary": {
        "description": "客户沟通痛点与定制侧重点摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "required": false,
        "renderHints": {
          "group": "commercial"
        }
      },
      "language": {
        "description": "产出语言",
        "schema": {
          "type": "string",
          "enum": [
            "zh",
            "en",
            "bilingual"
          ]
        },
        "required": true,
        "renderHints": {
          "badge": true,
          "group": "commercial"
        }
      },
      "templateAssetRef": {
        "description": "所使用的标准弹药库 Asset 模板路径或引用",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "required": false,
        "renderHints": {
          "group": "delivery"
        }
      },
      "generatedArtifactPath": {
        "description": "本地生成的定制 HTML/Markdown 制品绝对路径",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "required": false,
        "renderHints": {
          "group": "delivery"
        }
      },
      "previewUrl": {
        "description": "定制 Pitch Deck 本地/网关预览链接",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "required": false,
        "renderHints": {
          "prominent": true,
          "group": "delivery"
        }
      },
      "deliveryChannel": {
        "description": "拟外发渠道",
        "schema": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gmail",
            "feishu_im",
            "manual"
          ]
        },
        "required": true,
        "renderHints": {
          "badge": true,
          "group": "commercial"
        }
      },
      "customHeadline": {
        "description": "为该客户定制的封面标题/一句话定位",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "required": false,
        "renderHints": {
          "group": "commercial"
        }
      },
      "proposalSummary": {
        "description": "AIP 定制说明与发送建议摘要",
        "schema": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "required": false,
        "renderHints": {
          "group": "commercial"
        }
      },
      "dataScope": {
        "description": "数据披露边界",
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
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "sales-collateral"
      }
    ],
    "renderHints": {
      "group": "commercial",
      "icon": "presentation"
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
  }
];

export const crmLinkTypes = [
  {
    "apiName": "PersonOrganization",
    "description": "联系人所属组织（M:N）",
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
      "type": "Person",
      "name": "organizations",
      "cardinality": "many"
    },
    "to": {
      "type": "Organization",
      "name": "people",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OrganizationMergedInto",
    "description": "已归并别名组织指向主组织",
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
      "type": "Organization",
      "name": "mergedInto",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "mergedOrganizations",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OrganizationMergeDecision",
    "description": "组织归并所依据的已定案决定",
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
      "type": "Organization",
      "name": "mergeDecision",
      "cardinality": "one"
    },
    "to": {
      "type": "Decision",
      "name": "mergedOrganizations",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OpportunityOrganization",
    "description": "商机对应组织",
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
      "type": "Opportunity",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "opportunities",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OpportunityPrimaryContact",
    "description": "商机主联系人",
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
      "type": "Opportunity",
      "name": "primaryContact",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "primaryOpportunities",
      "cardinality": "many"
    }
  },
  {
    "apiName": "EvidenceOrganization",
    "description": "证据关联组织（如 CRM 接触活动）",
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
    "properties": {
      "sourceAuthority": {
        "description": "来源对账在创建此边时写入的归属。历史未标记边保留原归属。",
        "schema": { "type": "string", "enum": ["mdn-source-reconciliation"] }
      }
    },
    "from": {
      "type": "Evidence",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "evidences",
      "cardinality": "many"
    }
  },
  {
    "apiName": "EvidenceSalesOwner",
    "description": "已确认商务信号的商机负责人",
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
      "type": "Evidence",
      "name": "salesOwner",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "assignedSalesEvidence",
      "cardinality": "many"
    }
  },
  {
    "apiName": "EvidenceOpportunity",
    "description": "证据关联商机（如 CRM 接触活动）",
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
    "properties": {
      "sourceAuthority": {
        "description": "来源对账在创建此边时写入的归属。历史未标记边保留原归属。",
        "schema": { "type": "string", "enum": ["mdn-source-reconciliation"] }
      }
    },
    "from": {
      "type": "Evidence",
      "name": "opportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "evidences",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OpportunityOwnerPerson",
    "description": "商机主负责人规范联系人",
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
      "type": "Opportunity",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedOpportunities",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommunicationIntakeOrganization",
    "description": "沟通线索摄入单匹配的组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "intake-routing"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "intake"
    },
    "from": {
      "type": "CommunicationIntake",
      "name": "matchedOrganization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "communicationIntakes",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommunicationIntakeOpportunity",
    "description": "沟通线索摄入单匹配的商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "intake-routing"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "intake"
    },
    "from": {
      "type": "CommunicationIntake",
      "name": "matchedOpportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "communicationIntakes",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommunicationIntakeOwner",
    "description": "沟通线索摄入单责任人",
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
      "type": "CommunicationIntake",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "communicationIntakes",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommunicationIntakeEvidence",
    "description": "沟通线索摄入单派生的商务信号证据",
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
      "type": "CommunicationIntake",
      "name": "emittedEvidence",
      "cardinality": "one"
    },
    "to": {
      "type": "Evidence",
      "name": "sourceIntake",
      "cardinality": "many"
    }
  },
  {
    "apiName": "CommunicationIntakeDecision",
    "description": "沟通线索摄入单升级的待决事项",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "role",
        "name": "intake-escalation"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "intake"
    },
    "from": {
      "type": "CommunicationIntake",
      "name": "escalatedDecision",
      "cardinality": "one"
    },
    "to": {
      "type": "Decision",
      "name": "sourceIntakes",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OutreachThreadOwner",
    "description": "外联线程负责人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "OutreachThread",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedOutreachThreads",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OutreachThreadOrganization",
    "description": "外联线程关联客户组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "OutreachThread",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "outreachThreads",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OutreachThreadOpportunity",
    "description": "外联线程关联商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "OutreachThread",
      "name": "opportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "outreachThreads",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OutreachThreadLatestIntake",
    "description": "外联线程最近一次沟通线索单",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "OutreachThread",
      "name": "latestIntake",
      "cardinality": "one"
    },
    "to": {
      "type": "CommunicationIntake",
      "name": "outreachThreads",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestOwner",
    "description": "定制物料需求负责人",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "ownerPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "ownedSalesCollateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestOrganization",
    "description": "定制物料关联客户组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "organization",
      "cardinality": "one"
    },
    "to": {
      "type": "Organization",
      "name": "salesCollateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestOpportunity",
    "description": "定制物料关联商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "opportunity",
      "cardinality": "one"
    },
    "to": {
      "type": "Opportunity",
      "name": "salesCollateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestIntake",
    "description": "定制物料触发来源沟通单",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "sourceIntake",
      "cardinality": "one"
    },
    "to": {
      "type": "CommunicationIntake",
      "name": "salesCollateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestTemplateAsset",
    "description": "定制物料引用的标准模板资产",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "templateAsset",
      "cardinality": "one"
    },
    "to": {
      "type": "Asset",
      "name": "collateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestDeliverable",
    "description": "定制物料产出的交付版本",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "delivery"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "delivery"
    },
    "from": {
      "type": "SalesCollateralRequest",
      "name": "deliverable",
      "cardinality": "one"
    },
    "to": {
      "type": "DeliverableVersion",
      "name": "collateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "SalesCollateralRequestDispatch",
    "description": "定制物料关联的外发草稿单",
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
      "type": "SalesCollateralRequest",
      "name": "externalDispatch",
      "cardinality": "one"
    },
    "to": {
      "type": "ExternalDispatch",
      "name": "collateralRequests",
      "cardinality": "many"
    }
  },
  {
    "apiName": "OpportunityReferredByPerson",
    "description": "商机引荐人（将中间介绍人/生态伙伴与客户买方主联系人 primaryContact 解耦）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "role",
        "name": "referral"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "crm"
    },
    "from": {
      "type": "Opportunity",
      "name": "referredByPerson",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "referredOpportunities",
      "cardinality": "many"
    }
  },
  {
    "apiName": "PersonIntroducedByPerson",
    "description": "联系人之间的人际引荐关系（如朋友引荐潜在合作伙伴或关键决策人）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "role",
        "name": "referral"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "crm"
    },
    "from": {
      "type": "Person",
      "name": "introducedBy",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "introducedPeople",
      "cardinality": "many"
    }
  },
  {
    "apiName": "PersonMergedInto",
    "description": "重复跨渠道联系人归并指向的主联系人档案",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "role",
        "name": "entity-resolution"
      }
    ],
    "renderHints": {
      "prominent": false,
      "category": "crm"
    },
    "from": {
      "type": "Person",
      "name": "mergedInto",
      "cardinality": "one"
    },
    "to": {
      "type": "Person",
      "name": "mergedPersons",
      "cardinality": "many"
    }
  },
  {
    "apiName": "PersonMergeDecision",
    "description": "联系人归并关联的治理决定",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      }
    ],
    "renderHints": {
      "prominent": false,
      "category": "governance"
    },
    "from": {
      "type": "Person",
      "name": "mergeDecision",
      "cardinality": "one"
    },
    "to": {
      "type": "Decision",
      "name": "mergedPersons",
      "cardinality": "many"
    }
  }
];

export const crmActionTypes = [
  {
    "apiName": "RegisterOrganization",
    "description": "人工登记非 CRM 保留前缀的组织及来源映射",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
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
      "category": "crm",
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
        "orgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "legalName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "aliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 50
        },
        "partnerType": {
          "type": "string",
          "enum": [
            "channel",
            "delivery",
            "tech",
            "referral",
            "supplier",
            "other"
          ]
        },
        "customerStatus": {
          "type": "string",
          "enum": [
            "target",
            "contacted",
            "proposal_sent",
            "negotiation",
            "signed",
            "paused",
            "disqualified",
            "churned"
          ]
        },
        "partnerStatus": {
          "type": "string",
          "enum": [
            "discussing",
            "onboarding",
            "active",
            "paused",
            "terminated"
          ]
        },
        "industry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "sourceChannel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "customerType": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "cooperationMode": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "notes": {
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
        "orgRole"
      ],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [
      {
        "function": "CanRegisterOrganization",
        "arguments": {
          "id": {
            "parameter": "id"
          }
        },
        "message": "CRM 保留前缀（org-acc_ / org-par_ / person-con_）须通过数据源管道入库，禁止手工 RegisterOrganization"
      }
    ],
    "function": "RegisterOrganization"
  },
  {
    "apiName": "UpdateOrganizationProfile",
    "description": "人工维护组织档案（设置合同核实 legalName、确认状态及结构化属性）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "orgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "legalName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "aliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 50
        },
        "mergedAliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 200
        },
        "partnerType": {
          "type": "string",
          "enum": [
            "channel",
            "delivery",
            "tech",
            "referral",
            "supplier",
            "other"
          ]
        },
        "customerStatus": {
          "type": "string",
          "enum": [
            "target",
            "contacted",
            "proposal_sent",
            "negotiation",
            "signed",
            "paused",
            "disqualified",
            "churned"
          ]
        },
        "partnerStatus": {
          "type": "string",
          "enum": [
            "discussing",
            "onboarding",
            "active",
            "paused",
            "terminated"
          ]
        },
        "industry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "sourceChannel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "customerType": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "cooperationMode": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "notes": {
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
        "organization",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "organization": "Organization"
    },
    "submissionCriteria": [
      {
        "function": "CanUpdateOrganizationProfile",
        "arguments": {
          "organization": {
            "parameter": "organization"
          }
        },
        "message": "该组织已处于 superseded 或 revoked 状态，不可编辑"
      }
    ],
    "function": "UpdateOrganizationProfile"
  },
  {
    "apiName": "MergeOrganizations",
    "description": "依据已定案治理 Decision 将重复或双身份组织归并至主组织",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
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
      "category": "crm",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "properties": {
        "sourceOrganization": {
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
        "sourceExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetOrganization": {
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
        "targetExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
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
        "targetOrgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "sourceOrganization",
        "sourceExpectedRevision",
        "targetOrganization",
        "targetExpectedRevision",
        "decision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "sourceOrganization": "Organization",
      "targetOrganization": "Organization",
      "decision": "Decision"
    },
    "submissionCriteria": [
      {
        "function": "CanMergeOrganizations",
        "arguments": {
          "sourceOrganization": {
            "parameter": "sourceOrganization"
          },
          "targetOrganization": {
            "parameter": "targetOrganization"
          },
          "decision": {
            "parameter": "decision"
          }
        },
        "message": "组织归并需指定两个不同的有效组织，且必须由状态为 decided 的治理决定背书"
      }
    ],
    "function": "MergeOrganizations"
  },
  {
    "apiName": "RegisterPerson",
    "description": "人工登记非 CRM 保留前缀的业务联系人并关联所属组织（仅存脱敏渠道引用）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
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
      "category": "crm",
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
        "roleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "personCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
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
        },
        "contactValidity": {
          "type": "string",
          "enum": [
            "reachable",
            "pending"
          ]
        },
        "channelRef": {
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
        "name"
      ],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [
      {
        "function": "CanRegisterPerson",
        "arguments": {
          "id": {
            "parameter": "id"
          }
        },
        "message": "CRM 保留前缀（org-acc_ / org-par_ / person-con_）须通过数据源管道入库，禁止手工 RegisterPerson"
      }
    ],
    "function": "RegisterPerson"
  },
  {
    "apiName": "UpdatePersonProfile",
    "description": "人工更新联系人信息及 M:N 组织归属链接",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "roleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "personCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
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
        },
        "contactValidity": {
          "type": "string",
          "enum": [
            "reachable",
            "pending"
          ]
        },
        "channelRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "addOrganizations": {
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
        "removeOrganizations": {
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
        "person",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "person": "Person"
    },
    "submissionCriteria": [
      {
        "function": "CanUpdatePersonProfile",
        "arguments": {
          "person": {
            "parameter": "person"
          }
        },
        "message": "该联系人已处于 superseded 或 revoked 状态，不可编辑"
      }
    ],
    "function": "UpdatePersonProfile"
  },
  {
    "apiName": "RecordOpportunity",
    "description": "登记带来源映射、规范责任人、ISO 币种金额与推进阶段的商机",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
        "opportunityType": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "recruiting",
            "financing",
            "channel",
            "research"
          ]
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
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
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
        }
      },
      "required": [
        "id",
        "name",
        "stage",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RecordOpportunity"
  },
  {
    "apiName": "AdvanceOpportunityStage",
    "description": "按合法状态机推进未终结商机至新阶段并更新下一步计划",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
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
        "sourceVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "opportunity",
        "expectedRevision",
        "stage"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "opportunity": "Opportunity"
    },
    "submissionCriteria": [
      {
        "function": "CanAdvanceOpportunityStage",
        "arguments": {
          "opportunity": {
            "parameter": "opportunity"
          },
          "stage": {
            "parameter": "stage"
          }
        },
        "message": "商机阶段跃迁不合法：禁止修改终态（won/lost）、同阶段空转或跨两步及以上回退"
      }
    ],
    "function": "AdvanceOpportunityStage"
  },
  {
    "apiName": "UpdateOpportunityDetails",
    "description": "同阶段更新商机的下一步动作、金额、币种、报价状态、赢率或归属链接",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "profile-update"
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "opportunityType": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "recruiting",
            "financing",
            "channel",
            "research"
          ]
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
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        }
      },
      "required": [
        "opportunity",
        "expectedRevision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "opportunity": "Opportunity"
    },
    "submissionCriteria": [
      {
        "function": "CanUpdateOpportunityDetails",
        "arguments": {
          "opportunity": {
            "parameter": "opportunity"
          }
        },
        "message": "已终结（won / lost）商机不可修改商机明细"
      }
    ],
    "function": "UpdateOpportunityDetails"
  },
  {
    "apiName": "SubmitCrmSalesSignal",
    "description": "提交已经识别、归户的脱敏商务信号",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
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
        "sourceSystem": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "gmail",
            "feishu_mail"
          ]
        },
        "sourceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "projectKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        }
      },
      "required": [
        "sourceSystem",
        "sourceId",
        "occurredAt",
        "name",
        "projectKey",
        "organization",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "organization": "Organization",
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "SubmitCrmSalesSignal"
  },
  {
    "apiName": "ApplyCrmSalesSignal",
    "description": "将已归户的商务信号关联到已有商机或登记为线索",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
      },
      {
        "kind": "action-kind",
        "name": "registration"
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
        "evidence": {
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
        }
      },
      "required": [
        "evidence"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "evidence": "Evidence"
    },
    "submissionCriteria": [],
    "function": "ApplyCrmSalesSignal"
  },
  {
    "apiName": "TriageCommunicationIntake",
    "description": "按本体确定性规则自动分诊已摄入的沟通线索单（归档噪音 / 派发商务信号 / 升级待决事项）",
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
        }
      },
      "required": [
        "intake"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "intake": "CommunicationIntake"
    },
    "submissionCriteria": [],
    "function": "TriageCommunicationIntake"
  },
  {
    "apiName": "ProposeCommunicationIntakeConsultation",
    "description": "在隔离 Scenario 中暂存沟通线索 AIP 认知会诊提案（写入会诊建议、可选匹配组织/商机及待核准商务信号，须经确定性校验与独立审阅人批准后合入实盘）",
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
        "recommendedDisposition": {
          "type": "string",
          "enum": [
            "archive_noise",
            "submit_sales_signal",
            "keep_decision_pending",
            "escalate_delivery_issue",
            "create_work_item",
            "create_commitment",
            "request_collateral",
            "schedule_tentative"
          ]
        },
        "consultationSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "aipConfidence": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "matchedOrganization": {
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
        "matchedOpportunity": {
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
        "proposedNextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "workItemTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "workItemDueAt": {
          "type": "string",
          "format": "date-time"
        },
        "workItemDueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "workItemProject": {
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
        "collateralKind": {
          "type": "string",
          "enum": [
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "collateralTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "scheduleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "scheduleStartAt": {
          "type": "string",
          "format": "date-time"
        },
        "scheduleEndAt": {
          "type": "string",
          "format": "date-time"
        },
        "commitmentConfirmed": {
          "type": "boolean"
        },
        "commitmentTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "commitmentDeliverable": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "commitmentDueAt": {
          "type": "string",
          "format": "date-time"
        },
        "commitmentCriterion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "commitmentProject": {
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
        }
      },
      "required": [
        "intake",
        "recommendedDisposition",
        "consultationSummary",
        "aipConfidence"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "intake": "CommunicationIntake"
    },
    "submissionCriteria": [],
    "function": "ProposeCommunicationIntakeConsultation"
  },
  {
    "apiName": "RecordEvidence",
    "description": "独立登记可追溯证据（如 CRM 接触活动、发件记录、POC 学习或交接演练）并关联组织/商机",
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
            "confirmed_scope",
            "internal_verification",
            "acceptance_decision",
            "outreach_activity",
            "delivery_dispatch",
            "poc_learning",
            "handover_drill",
            "project_summary_source",
            "billing_receipt",
            "meeting_minutes"
          ]
        },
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
        },
        "meetingFollowThroughStatus": {
          "type": "string",
          "enum": [
            "pending",
            "proposed",
            "completed",
            "skipped"
          ]
        }
      },
      "required": [
        "id",
        "name",
        "kind",
        "sourceRef",
        "sourceVersion",
        "occurredAt"
      ],
      "additionalProperties": false
    },
    "objectParameters": {},
    "submissionCriteria": [],
    "function": "RecordEvidence"
  },
  {
    "apiName": "UpsertOutreachThread",
    "description": "按 channel + threadRef / peerFingerprint 创建或更新外联跟进线程；对方回信时自动置为 replied 并终止催跟，我方发件时自动设置 D+3 沉默提醒点",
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
        "name": "crm-sync-allowed"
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
        "channel": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail"
          ]
        },
        "threadRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "peerLabel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "peerFingerprint": {
          "type": "string",
          "minLength": 1,
          "maxLength": 120
        },
        "subject": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "direction": {
          "type": "string",
          "enum": [
            "outbound",
            "inbound",
            "bidirectional"
          ]
        },
        "lastOutboundAt": {
          "type": "string",
          "format": "date-time"
        },
        "lastInboundAt": {
          "type": "string",
          "format": "date-time"
        },
        "lastMessageSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "targetRecipientHint": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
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
        "latestIntake": {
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
        "forceReplyState": {
          "type": "string",
          "enum": [
            "awaiting_reply",
            "follow_up_due",
            "follow_up_proposed",
            "follow_up_sent",
            "replied",
            "dormant",
            "bounced",
            "closed"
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
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        }
      },
      "required": [
        "channel",
        "threadRef",
        "peerLabel",
        "peerFingerprint",
        "subject",
        "direction",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "UpsertOutreachThread"
  },
  {
    "apiName": "ScanDueOutreachAndOpportunities",
    "description": "扫描已到沉默提醒时间（nextFollowUpAt <= now）的外联线程及 nextActionDue 逾期的活跃商机，将到期线程推进为 follow_up_due 以自动唤醒认知跟进 Scenario",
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
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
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
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        },
        "maxThreadsPerRun": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50
        },
        "includeOverdueOpportunities": {
          "type": "boolean"
        }
      },
      "required": [
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "ScanDueOutreachAndOpportunities"
  },
  {
    "apiName": "CheckOutreachSilence",
    "description": "针对单条外联线程执行沉默超期核查（供 Foundry ObservationInterest / ScheduledAction 定时调度触发）",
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
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        }
      },
      "required": [
        "thread"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "thread": "OutreachThread"
    },
    "submissionCriteria": [],
    "function": "CheckOutreachSilence"
  },
  {
    "apiName": "ProposeOutreachFollowUp",
    "description": "在隔离 Scenario 中暂存沉默未回复外联的跟进策略与 Tier-2 ExternalDispatch 邮件/消息草稿（零自动发送，须审阅批准后合入并放行）",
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
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "strategyAction": {
          "type": "string",
          "enum": [
            "send_follow_up",
            "switch_channel",
            "mark_dormant"
          ]
        },
        "cadenceStage": {
          "type": "string",
          "enum": [
            "d1_receipt_check",
            "d3_nudge",
            "d7_value_add",
            "d14_channel_switch",
            "dormant"
          ]
        },
        "followUpStrategySummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "nextFollowUpDays": {
          "type": "integer",
          "minimum": 1,
          "maximum": 30
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im",
            "feishu_task"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send",
            "task_create"
          ]
        },
        "draftSubject": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "draftBody": {
          "type": "string",
          "minLength": 10,
          "maxLength": 6000
        },
        "draftTargetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "updatedOpportunityNextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        }
      },
      "required": [
        "thread",
        "strategyAction",
        "cadenceStage",
        "followUpStrategySummary"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "thread": "OutreachThread"
    },
    "submissionCriteria": [],
    "function": "ProposeOutreachFollowUp"
  },
  {
    "apiName": "MergeOutreachFollowUpProposal",
    "description": "将经独立审阅人批准的外联沉默跟进 Scenario 提案原子合并至 MDNCompany 实盘账本（含已暂存的 Tier-2 ExternalDispatch 草稿）",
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
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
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
        "thread",
        "scenarioId",
        "revision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "thread": "OutreachThread"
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
          "OutreachThread",
          "ExternalDispatch",
          "Opportunity",
          "Evidence"
        ],
        "linkTypes": [
          "ExternalDispatchOwner",
          "ExternalDispatchOrganization",
          "ExternalDispatchOpportunity",
          "ExternalDispatchOutreachThread",
          "EvidenceOrganization",
          "EvidenceOpportunity",
          "EvidenceSalesOwner"
        ]
      }
    ],
    "result": {
      "type": "OntologyScenario",
      "id": {
        "parameter": "scenarioId"
      }
    }
  },
  {
    "apiName": "RequestSalesCollateral",
    "description": "登记一条定制公司介绍 / Pitch Deck / 方案单页制作需求单，自动触发定制生成 Cognitive Workflow",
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
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
        "requestKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "collateralKind": {
          "type": "string",
          "enum": [
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "targetIndustry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "painPointsSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "language": {
          "type": "string",
          "enum": [
            "zh",
            "en",
            "bilingual"
          ]
        },
        "deliveryChannel": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gmail",
            "feishu_im",
            "manual"
          ]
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
        "sourceIntake": {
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
        "templateAsset": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        }
      },
      "required": [
        "requestKey",
        "name",
        "collateralKind",
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "RequestSalesCollateral"
  },
  {
    "apiName": "ProposeTailoredSalesCollateral",
    "description": "在隔离 Scenario 中基于标准 Pitch Deck/销售弹药库模板生成客户定制版 HTML Pitch Deck，登记 DeliverableVersion 并暂存附带预览链接的 Tier-2 ExternalDispatch 外发草稿",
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
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "templateAsset": {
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
        "targetIndustry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "customHeadline": {
          "type": "string",
          "minLength": 4,
          "maxLength": 500
        },
        "industryPainPoints": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 2,
            "maxLength": 400
          },
          "minItems": 1,
          "maxLength": 6
        },
        "tailoredValueProps": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 2,
            "maxLength": 400
          },
          "minItems": 1,
          "maxLength": 6
        },
        "recommendedPilotScope": {
          "type": "string",
          "minLength": 6,
          "maxLength": 1200
        },
        "caseStudyHighlight": {
          "type": "string",
          "minLength": 6,
          "maxLength": 1200
        },
        "proposalSummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send"
          ]
        },
        "emailSubject": {
          "type": "string",
          "minLength": 2,
          "maxLength": 300
        },
        "emailBody": {
          "type": "string",
          "minLength": 10,
          "maxLength": 6000
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "request",
        "customHeadline",
        "industryPainPoints",
        "tailoredValueProps",
        "recommendedPilotScope",
        "proposalSummary",
        "emailSubject",
        "emailBody"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "request": "SalesCollateralRequest"
    },
    "submissionCriteria": [],
    "function": "ProposeTailoredSalesCollateral"
  },
  {
    "apiName": "MergeSalesCollateralProposal",
    "description": "将经独立审阅人批准的定制公司介绍/Pitch Deck Scenario 提案原子合并至 MDNCompany 实盘账本（含 DeliverableVersion 与 Tier-2 ExternalDispatch 外发草稿）",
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
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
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
        "request",
        "scenarioId",
        "revision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "request": "SalesCollateralRequest"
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
          "SalesCollateralRequest",
          "DeliverableVersion",
          "ExternalDispatch",
          "Evidence",
          "OutreachThread"
        ],
        "linkTypes": [
          "SalesCollateralRequestTemplateAsset",
          "SalesCollateralRequestDeliverable",
          "SalesCollateralRequestDispatch",
          "ExternalDispatchOwner",
          "ExternalDispatchOrganization",
          "ExternalDispatchOpportunity",
          "ExternalDispatchOutreachThread",
          "OutreachThreadOwner",
          "OutreachThreadOrganization",
          "OutreachThreadOpportunity",
          "EvidenceOrganization",
          "EvidenceOpportunity",
          "EvidenceSalesOwner"
        ]
      }
    ],
    "result": {
      "type": "OntologyScenario",
      "id": {
        "parameter": "scenarioId"
      }
    }
  },
  {
    "apiName": "ProposePostMeetingFollowThrough",
    "description": "在隔离 Scenario 中基于外部客户会议纪要一次性产出：商机下一步更新 + 可选定制 Pitch Deck 需求单 + Tier-2 ExternalDispatch 会后确认邮件草稿",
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
        "evidence": {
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
        "followThroughSummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "updatedOpportunityStage": {
          "type": "string",
          "enum": [
            "research",
            "lead",
            "qualified",
            "proposal",
            "negotiation"
          ]
        },
        "updatedOpportunityNextAction": {
          "type": "string",
          "minLength": 4,
          "maxLength": 1000
        },
        "updatedOpportunityNextActionDue": {
          "type": "string",
          "minLength": 8,
          "maxLength": 40
        },
        "requestCollateralKind": {
          "type": "string",
          "enum": [
            "none",
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "collateralPainPointsSummary": {
          "type": "string",
          "minLength": 6,
          "maxLength": 2000
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send"
          ]
        },
        "recapSubject": {
          "type": "string",
          "minLength": 2,
          "maxLength": 300
        },
        "recapBody": {
          "type": "string",
          "minLength": 15,
          "maxLength": 6000
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "evidence",
        "followThroughSummary",
        "recapSubject",
        "recapBody"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "evidence": "Evidence"
    },
    "submissionCriteria": [],
    "function": "ProposePostMeetingFollowThrough"
  },
  {
    "apiName": "MergePostMeetingFollowThrough",
    "description": "将经独立审阅人批准的会后 24h 自动跟进三件套 Scenario 提案原子合并至 MDNCompany 实盘账本",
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
        "evidence": {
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
        "evidence",
        "scenarioId",
        "revision"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "evidence": "Evidence"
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
          "Evidence",
          "Opportunity",
          "SalesCollateralRequest",
          "ExternalDispatch"
        ],
        "linkTypes": [
          "SalesCollateralRequestOwner",
          "SalesCollateralRequestOrganization",
          "SalesCollateralRequestOpportunity",
          "ExternalDispatchOwner",
          "ExternalDispatchOrganization",
          "ExternalDispatchOpportunity"
        ]
      }
    ],
    "result": {
      "type": "OntologyScenario",
      "id": {
        "parameter": "scenarioId"
      }
    }
  },
  {
    "apiName": "ScanCrmHygieneAndReferrals",
    "description": "扫描停滞超期商机（lead > 30 天 / qualified > 21 天）与推进至 qualified/proposal/won 的伙伴引荐商机，生成待审阅外联/卫生提案线程",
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
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "properties": {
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
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        },
        "leadStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        },
        "qualifiedStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        },
        "maxThreadsPerRun": {
          "type": "integer",
          "minimum": 1,
          "maximum": 20
        }
      },
      "required": [
        "ownerPerson"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "ownerPerson": "Person"
    },
    "submissionCriteria": [],
    "function": "ScanCrmHygieneAndReferrals"
  },
  {
    "apiName": "MarkSalesCollateralDelivered",
    "description": "将已通过外部渠道（如手动邮件/微信）实际交付的定制物料需求单（SalesCollateralRequest）核销为 delivered 并记录交付回执",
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
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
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
        "deliveryChannel": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gmail",
            "feishu_im",
            "wechat",
            "manual"
          ]
        },
        "deliverySummary": {
          "type": "string",
          "minLength": 4,
          "maxLength": 4000
        },
        "evidenceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "request",
        "expectedRevision",
        "deliverySummary"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "request": "SalesCollateralRequest"
    },
    "submissionCriteria": [],
    "function": "MarkSalesCollateralDelivered"
  },
  {
    "apiName": "DismissCommunicationIntake",
    "description": "关闭指定误归档的沟通待决，不触发对外联络",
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
        "expectedIntakeRevision": {
          "type": "integer",
          "minimum": 1
        },
        "expectedDecisionRevision": {
          "type": "integer",
          "minimum": 1
        },
        "disposition": {
          "type": "string",
          "enum": [
            "private_only",
            "no_action"
          ]
        }
      },
      "required": [
        "intake",
        "decision",
        "expectedIntakeRevision",
        "expectedDecisionRevision",
        "disposition"
      ],
      "additionalProperties": false
    },
    "objectParameters": {
      "intake": "CommunicationIntake",
      "decision": "Decision"
    },
    "submissionCriteria": [],
    "function": "DismissCommunicationIntake"
  },
  {
    "apiName": "RunOpportunityQualificationPlaybook",
    "description": "商机推进手册动态执行动作：自动沿链接读取商机关联的 Project、Organization 与负责人（OpportunityOwnerPerson），使用 ctx.now 动态生成范围核验 WorkItem 与进展 Evidence，避免写死项目 ID、负责人与日期。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Opportunity"
            },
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
        "playbookVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        }
      },
      "required": [
        "opportunity"
      ]
    },
    "objectParameters": {
      "opportunity": "Opportunity"
    },
    "submissionCriteria": [],
    "function": "RunOpportunityQualificationPlaybook"
  },
  {
    "apiName": "RecordCommunicationIntakePriorityScore",
    "description": "通过 Foundry ctx.compute.invoke() 调用已绑定的 crm_intake_priority_scorer 模型为沟通线索打分，并将 computeInvocationId 与不可变模型摘要落盘至 CommunicationIntake 以串联后续真实结果反馈",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "ml-scoring"
      }
    ],
    "renderHints": {
      "category": "commercial",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "intake": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "CommunicationIntake"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "intake"
      ]
    },
    "objectParameters": {
      "intake": "CommunicationIntake"
    },
    "submissionCriteria": [],
    "function": "RecordCommunicationIntakePriorityScore"
  },
  {
    "apiName": "RecordOpportunityPriorityScore",
    "description": "通过 Foundry ctx.compute.invoke() 调用已绑定的 crm_opportunity_priority_scorer 冷启动模型为商机打分，并将 computeInvocationId 与口径分层落盘至 Opportunity 以串联后续阶段推进/外联反馈",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "ml-scoring"
      }
    ],
    "renderHints": {
      "category": "commercial",
      "confirmRequired": false
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Opportunity"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "opportunity"
      ]
    },
    "objectParameters": {
      "opportunity": "Opportunity"
    },
    "submissionCriteria": [],
    "function": "RecordOpportunityPriorityScore"
  },
  {
    "apiName": "CancelSalesCollateralRequest",
    "description": "取消或驳回未交付的定制销售物料需求单（解决自动误触发或过期物料单无法合法退出的问题）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "commercial"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "commercial",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "request": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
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
        }
      },
      "required": [
        "request",
        "expectedRevision",
        "reason"
      ]
    },
    "objectParameters": {
      "request": "SalesCollateralRequest"
    },
    "submissionCriteria": [
      {
        "function": "CanCancelSalesCollateralRequest",
        "arguments": {
          "request": {
            "parameter": "request"
          }
        },
        "message": "仅尚未终结（非 delivered / rejected）的销售物料需求单可取消或驳回"
      }
    ],
    "function": "CancelSalesCollateralRequest"
  },
  {
    "apiName": "RetractEvidence",
    "description": "撤回或用新证据替代误录的 MDN 自建证据（保留原记录审计痕迹并阻断未应用的误触发商务信号）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "governance"
      },
      {
        "kind": "action-kind",
        "name": "state-transition"
      }
    ],
    "renderHints": {
      "prominent": true,
      "category": "governance",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "evidence": {
          "type": "object",
          "additionalProperties": false,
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
        "supersededBy": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "evidence",
        "expectedRevision",
        "reason"
      ]
    },
    "objectParameters": {
      "evidence": "Evidence"
    },
    "submissionCriteria": [
      {
        "function": "CanRetractEvidence",
        "arguments": {
          "evidence": {
            "parameter": "evidence"
          },
          "supersededBy": {
            "parameter": "supersededBy"
          }
        },
        "message": "外部管道权威源证据（ev-min- / ev-cal- / ev-funnel-）或已撤回/替代证据不可在 MDN 内直接撤回"
      }
    ],
    "function": "RetractEvidence"
  },
  {
    "apiName": "MergePersons",
    "description": "将跨渠道重复建档的联系人归并至主联系人（保留别名与归并审计边，迁移组织关联）",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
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
      "category": "crm",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "sourcePerson": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "sourceExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetPerson": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "targetExpectedRevision": {
          "type": "integer",
          "minimum": 1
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
        },
        "targetPersonCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "sourcePerson",
        "sourceExpectedRevision",
        "targetPerson",
        "targetExpectedRevision"
      ]
    },
    "objectParameters": {
      "sourcePerson": "Person",
      "targetPerson": "Person"
    },
    "submissionCriteria": [
      {
        "function": "CanMergePersons",
        "arguments": {
          "sourcePerson": {
            "parameter": "sourcePerson"
          },
          "targetPerson": {
            "parameter": "targetPerson"
          },
          "decision": {
            "parameter": "decision"
          }
        },
        "message": "联系人归并需指定两个不同的有效联系人，且若提供治理决定须处于 decided 状态"
      }
    ],
    "function": "MergePersons"
  },
  {
    "apiName": "ReopenOpportunity",
    "description": "对误判终结或客户重启需求的终态商机（lost / won）执行带审计理由的受控重开",
    "typeClasses": [
      {
        "kind": "domain",
        "name": "crm"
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
      "category": "crm",
      "confirmRequired": true
    },
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetStage": {
          "type": "string",
          "enum": [
            "research",
            "lead",
            "qualified",
            "proposal",
            "negotiation"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 6,
          "maxLength": 2000
        },
        "nextAction": {
          "type": "string",
          "minLength": 2,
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
        "opportunity",
        "expectedRevision",
        "targetStage",
        "reason",
        "nextAction"
      ]
    },
    "objectParameters": {
      "opportunity": "Opportunity"
    },
    "submissionCriteria": [
      {
        "function": "CanReopenOpportunity",
        "arguments": {
          "opportunity": {
            "parameter": "opportunity"
          },
          "targetStage": {
            "parameter": "targetStage"
          },
          "decision": {
            "parameter": "decision"
          }
        },
        "message": "仅终态（lost / won）商机可受控重开，且 won 商机仅允许重开至 proposal 或 negotiation"
      }
    ],
    "function": "ReopenOpportunity"
  }
];

export const crmFunctionTypes = [
  {
    "apiName": "RegisterOrganization",
    "description": "人工登记非 CRM 保留前缀的组织及来源映射",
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
        "orgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "legalName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "aliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 50
        },
        "partnerType": {
          "type": "string",
          "enum": [
            "channel",
            "delivery",
            "tech",
            "referral",
            "supplier",
            "other"
          ]
        },
        "customerStatus": {
          "type": "string",
          "enum": [
            "target",
            "contacted",
            "proposal_sent",
            "negotiation",
            "signed",
            "paused",
            "disqualified",
            "churned"
          ]
        },
        "partnerStatus": {
          "type": "string",
          "enum": [
            "discussing",
            "onboarding",
            "active",
            "paused",
            "terminated"
          ]
        },
        "industry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "sourceChannel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "customerType": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "cooperationMode": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "notes": {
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
        "orgRole"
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
    "apiName": "UpdateOrganizationProfile",
    "description": "人工维护组织档案（设置合同核实 legalName、确认状态及结构化属性）",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "orgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "legalName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "aliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 50
        },
        "mergedAliases": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "maxItems": 200
        },
        "partnerType": {
          "type": "string",
          "enum": [
            "channel",
            "delivery",
            "tech",
            "referral",
            "supplier",
            "other"
          ]
        },
        "customerStatus": {
          "type": "string",
          "enum": [
            "target",
            "contacted",
            "proposal_sent",
            "negotiation",
            "signed",
            "paused",
            "disqualified",
            "churned"
          ]
        },
        "partnerStatus": {
          "type": "string",
          "enum": [
            "discussing",
            "onboarding",
            "active",
            "paused",
            "terminated"
          ]
        },
        "industry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "sourceChannel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "customerType": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "cooperationMode": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "notes": {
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
        "organization",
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
    "apiName": "MergeOrganizations",
    "description": "依据已定案治理 Decision 将重复或双身份组织归并至主组织",
    "parameters": {
      "type": "object",
      "properties": {
        "sourceOrganization": {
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
        "sourceExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetOrganization": {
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
        "targetExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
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
        "targetOrgRole": {
          "type": "string",
          "enum": [
            "client",
            "partner",
            "vendor",
            "internal",
            "prospect",
            "mixed"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "sourceOrganization",
        "sourceExpectedRevision",
        "targetOrganization",
        "targetExpectedRevision",
        "decision"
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
    "apiName": "RegisterPerson",
    "description": "人工登记非 CRM 保留前缀的业务联系人并关联所属组织（仅存脱敏渠道引用）",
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
        "roleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "personCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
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
        },
        "contactValidity": {
          "type": "string",
          "enum": [
            "reachable",
            "pending"
          ]
        },
        "channelRef": {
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
        "name"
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
    "apiName": "UpdatePersonProfile",
    "description": "人工更新联系人信息及 M:N 组织归属链接",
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "roleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "personCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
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
        },
        "contactValidity": {
          "type": "string",
          "enum": [
            "reachable",
            "pending"
          ]
        },
        "channelRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "addOrganizations": {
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
        "removeOrganizations": {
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
        "person",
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
    "apiName": "RecordOpportunity",
    "description": "登记带来源映射、规范责任人、ISO 币种金额与推进阶段的商机",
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
        "opportunityType": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "recruiting",
            "financing",
            "channel",
            "research"
          ]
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
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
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
        }
      },
      "required": [
        "id",
        "name",
        "stage",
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
    "apiName": "AdvanceOpportunityStage",
    "description": "按合法状态机推进未终结商机至新阶段并更新下一步计划",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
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
        "sourceVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "opportunity",
        "expectedRevision",
        "stage"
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
    "apiName": "UpdateOpportunityDetails",
    "description": "同阶段更新商机的下一步动作、金额、币种、报价状态、赢率或归属链接",
    "parameters": {
      "type": "object",
      "properties": {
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
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "opportunityType": {
          "type": "string",
          "enum": [
            "sales",
            "partnership",
            "recruiting",
            "financing",
            "channel",
            "research"
          ]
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
        "pricingStatus": {
          "type": "string",
          "enum": [
            "unpriced",
            "indicative",
            "quoted",
            "contracted"
          ]
        },
        "winRate": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "nextActionDue": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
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
        }
      },
      "required": [
        "opportunity",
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
    "apiName": "SubmitCrmSalesSignal",
    "description": "提交已经识别、归户的脱敏商务信号",
    "parameters": {
      "type": "object",
      "properties": {
        "sourceSystem": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "gmail",
            "feishu_mail"
          ]
        },
        "sourceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "projectKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "nextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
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
        }
      },
      "required": [
        "sourceSystem",
        "sourceId",
        "occurredAt",
        "name",
        "projectKey",
        "organization",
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
    "edits": true,
    "dependencies": {
      "objectTypes": [
        "Evidence",
        "Organization",
        "Person",
        "Opportunity",
        "CommunicationIntake"
      ],
      "linkTypes": [
        "EvidenceOrganization",
        "EvidenceSalesOwner",
        "EvidenceOpportunity"
      ]
    }
  },
  {
    "apiName": "ApplyCrmSalesSignal",
    "description": "将已归户的商务信号关联到已有商机或登记为线索",
    "parameters": {
      "type": "object",
      "properties": {
        "evidence": {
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
        }
      },
      "required": [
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
    "apiName": "TriageCommunicationIntake",
    "description": "按本体确定性规则自动分诊已摄入的沟通线索单（归档噪音 / 派发商务信号 / 升级待决事项）",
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
        }
      },
      "required": [
        "intake"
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
    "apiName": "ProposeCommunicationIntakeConsultation",
    "description": "在隔离 Scenario 中暂存沟通线索 AIP 认知会诊提案（写入会诊建议、可选匹配组织/商机及待核准商务信号，须经确定性校验与独立审阅人批准后合入实盘）",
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
        "recommendedDisposition": {
          "type": "string",
          "enum": [
            "archive_noise",
            "submit_sales_signal",
            "keep_decision_pending",
            "escalate_delivery_issue",
            "create_work_item",
            "create_commitment",
            "request_collateral",
            "schedule_tentative"
          ]
        },
        "consultationSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 8000
        },
        "aipConfidence": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "matchedOrganization": {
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
        "matchedOpportunity": {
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
        "proposedNextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "workItemTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "workItemDueAt": {
          "type": "string",
          "format": "date-time"
        },
        "workItemDueCondition": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "workItemProject": {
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
        "collateralKind": {
          "type": "string",
          "enum": [
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "collateralTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "scheduleTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "scheduleStartAt": {
          "type": "string",
          "format": "date-time"
        },
        "scheduleEndAt": {
          "type": "string",
          "format": "date-time"
        },
        "commitmentConfirmed": {
          "type": "boolean"
        },
        "commitmentTitle": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "commitmentDeliverable": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "commitmentDueAt": {
          "type": "string",
          "format": "date-time"
        },
        "commitmentCriterion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "commitmentProject": {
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
        }
      },
      "required": [
        "intake",
        "recommendedDisposition",
        "consultationSummary",
        "aipConfidence"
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
    "apiName": "RecordEvidence",
    "description": "独立登记可追溯证据（如 CRM 接触活动、发件记录、POC 学习或交接演练）并关联组织/商机",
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
            "confirmed_scope",
            "internal_verification",
            "acceptance_decision",
            "outreach_activity",
            "delivery_dispatch",
            "poc_learning",
            "handover_drill",
            "project_summary_source",
            "billing_receipt",
            "meeting_minutes"
          ]
        },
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
        },
        "meetingFollowThroughStatus": {
          "type": "string",
          "enum": [
            "pending",
            "proposed",
            "completed",
            "skipped"
          ]
        }
      },
      "required": [
        "id",
        "name",
        "kind",
        "sourceRef",
        "sourceVersion",
        "occurredAt"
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
    "apiName": "CanRegisterOrganization",
    "description": "人工登记组织不得使用 CRM 数据源保留前缀（org-acc_ / org-par_ / person-con_）",
    "parameters": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        }
      },
      "required": [
        "id"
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
    "apiName": "CanUpdateOrganizationProfile",
    "description": "已归并或作废组织不可直接编辑",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "organization"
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
    "apiName": "CanMergeOrganizations",
    "description": "校验源/目标组织互斥且有效，且已关联已定案的治理 Decision",
    "parameters": {
      "type": "object",
      "properties": {
        "sourceOrganization": {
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
        "targetOrganization": {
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
        }
      },
      "required": [
        "sourceOrganization",
        "targetOrganization",
        "decision"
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
    "apiName": "CanRegisterPerson",
    "description": "人工登记联系人不得使用 CRM 数据源保留前缀（org-acc_ / org-par_ / person-con_）",
    "parameters": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        }
      },
      "required": [
        "id"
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
    "apiName": "CanUpdatePersonProfile",
    "description": "已替代或作废联系人不可编辑",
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
        }
      },
      "required": [
        "person"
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
    "apiName": "CanAdvanceOpportunityStage",
    "description": "按共享状态机表校验商机推进合法性（允许前推/赢单/输单/回退一步，禁止回退两步以上或修改终态）",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "opportunity",
        "stage"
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
    "apiName": "CanUpdateOpportunityDetails",
    "description": "仅未终结商机支持同阶段明细更新",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "opportunity"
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
    "apiName": "GetCommunicationIntakeContext",
    "description": "读取单条沟通线索摄入单及其关联组织/商机/待决事项，以及当前活跃 CRM 组织与商机精简上下文（专供 AIP 认知会诊只读查询）",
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
        }
      },
      "required": [
        "intake"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "intake": {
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
        },
        "escalatedDecision": {
          "anyOf": [
            {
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
                "status": {
                  "type": "string",
                  "enum": [
                    "pending",
                    "decided",
                    "superseded"
                  ]
                },
                "question": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 2000
                },
                "optionsSummary": {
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
                "status",
                "question",
                "optionsSummary"
              ],
              "additionalProperties": false
            },
            {
              "type": "null"
            }
          ]
        },
        "organizations": {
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
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 2000
              },
              "orgRole": {
                "type": "string",
                "enum": [
                  "client",
                  "partner",
                  "vendor",
                  "internal",
                  "prospect",
                  "mixed"
                ]
              },
              "customerStatus": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "aliases": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 2000
                }
              }
            },
            "required": [
              "id",
              "ref",
              "name",
              "orgRole",
              "customerStatus",
              "aliases"
            ],
            "additionalProperties": false
          }
        },
        "activeOpportunities": {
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
              "organizationId": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "organizationName": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "nextAction": {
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
              "organizationId",
              "organizationName",
              "nextAction"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "intake",
        "escalatedDecision",
        "organizations",
        "activeOpportunities"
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
    "apiName": "ValidateCommunicationIntakeConsultation",
    "description": "对 Scenario 中暂存的沟通线索 AIP 会诊提案执行确定性业务与脱敏硬校验（作为 Cognitive Workflow validation 门禁）",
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
        }
      },
      "required": [
        "intake"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "valid": {
          "type": "boolean"
        },
        "reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "intakeId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "recommendedDisposition": {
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
        "hasMatchedOrganization": {
          "type": "boolean"
        },
        "hasEmittedEvidence": {
          "type": "boolean"
        }
      },
      "required": [
        "valid",
        "reason",
        "intakeId",
        "recommendedDisposition",
        "aipConfidence",
        "hasMatchedOrganization",
        "hasEmittedEvidence"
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
    "apiName": "ReadCrmOrganizationSnapshot",
    "description": "读取外部 CRM 组织主数据快照（仅覆盖系统同步字段，排除人工核实与编辑态字段）",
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
    "apiName": "ReadCrmPersonSnapshot",
    "description": "读取外部 CRM 脱敏联系人快照（仅覆盖系统同步字段，排除人工编辑态字段）",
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
    "apiName": "UpsertOutreachThread",
    "description": "按 channel + threadRef / peerFingerprint 创建或更新外联跟进线程；对方回信时自动置为 replied 并终止催跟，我方发件时自动设置 D+3 沉默提醒点",
    "parameters": {
      "type": "object",
      "properties": {
        "channel": {
          "type": "string",
          "enum": [
            "wechat",
            "feishu_im",
            "feishu_mail",
            "gmail"
          ]
        },
        "threadRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "peerLabel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "peerFingerprint": {
          "type": "string",
          "minLength": 1,
          "maxLength": 120
        },
        "subject": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "direction": {
          "type": "string",
          "enum": [
            "outbound",
            "inbound",
            "bidirectional"
          ]
        },
        "lastOutboundAt": {
          "type": "string",
          "format": "date-time"
        },
        "lastInboundAt": {
          "type": "string",
          "format": "date-time"
        },
        "lastMessageSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        },
        "targetRecipientHint": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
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
        "latestIntake": {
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
        "forceReplyState": {
          "type": "string",
          "enum": [
            "awaiting_reply",
            "follow_up_due",
            "follow_up_proposed",
            "follow_up_sent",
            "replied",
            "dormant",
            "bounced",
            "closed"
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
        "occurredAt": {
          "type": "string",
          "format": "date-time"
        }
      },
      "required": [
        "channel",
        "threadRef",
        "peerLabel",
        "peerFingerprint",
        "subject",
        "direction",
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
    "apiName": "ScanDueOutreachAndOpportunities",
    "description": "扫描已到沉默提醒时间（nextFollowUpAt <= now）的外联线程及 nextActionDue 逾期的活跃商机，将到期线程推进为 follow_up_due 以自动唤醒认知跟进 Scenario",
    "parameters": {
      "type": "object",
      "properties": {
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
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        },
        "maxThreadsPerRun": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50
        },
        "includeOverdueOpportunities": {
          "type": "boolean"
        }
      },
      "required": [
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
    "apiName": "CheckOutreachSilence",
    "description": "针对单条外联线程执行沉默超期核查（供 Foundry ObservationInterest / ScheduledAction 定时调度触发）",
    "parameters": {
      "type": "object",
      "properties": {
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        }
      },
      "required": [
        "thread"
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
    "apiName": "ProposeOutreachFollowUp",
    "description": "在隔离 Scenario 中暂存沉默未回复外联的跟进策略与 Tier-2 ExternalDispatch 邮件/消息草稿（零自动发送，须审阅批准后合入并放行）",
    "parameters": {
      "type": "object",
      "properties": {
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "strategyAction": {
          "type": "string",
          "enum": [
            "send_follow_up",
            "switch_channel",
            "mark_dormant"
          ]
        },
        "cadenceStage": {
          "type": "string",
          "enum": [
            "d1_receipt_check",
            "d3_nudge",
            "d7_value_add",
            "d14_channel_switch",
            "dormant"
          ]
        },
        "followUpStrategySummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "nextFollowUpDays": {
          "type": "integer",
          "minimum": 1,
          "maximum": 30
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im",
            "feishu_task"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send",
            "task_create"
          ]
        },
        "draftSubject": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "draftBody": {
          "type": "string",
          "minLength": 10,
          "maxLength": 6000
        },
        "draftTargetSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        },
        "updatedOpportunityNextAction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        }
      },
      "required": [
        "thread",
        "strategyAction",
        "cadenceStage",
        "followUpStrategySummary"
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
    "apiName": "RequestSalesCollateral",
    "description": "登记一条定制公司介绍 / Pitch Deck / 方案单页制作需求单，自动触发定制生成 Cognitive Workflow",
    "parameters": {
      "type": "object",
      "properties": {
        "requestKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]*$"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500
        },
        "collateralKind": {
          "type": "string",
          "enum": [
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "targetIndustry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "painPointsSummary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "language": {
          "type": "string",
          "enum": [
            "zh",
            "en",
            "bilingual"
          ]
        },
        "deliveryChannel": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gmail",
            "feishu_im",
            "manual"
          ]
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
        "sourceIntake": {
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
        "templateAsset": {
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
        "dataScope": {
          "type": "string",
          "enum": [
            "company_internal",
            "project_restricted",
            "client_confidential",
            "public_safe"
          ]
        }
      },
      "required": [
        "requestKey",
        "name",
        "collateralKind",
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
    "apiName": "ProposeTailoredSalesCollateral",
    "description": "在隔离 Scenario 中基于标准 Pitch Deck/销售弹药库模板生成客户定制版 HTML Pitch Deck，登记 DeliverableVersion 并暂存附带预览链接的 Tier-2 ExternalDispatch 外发草稿",
    "parameters": {
      "type": "object",
      "properties": {
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "type",
            "id"
          ],
          "additionalProperties": false
        },
        "templateAsset": {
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
        "targetIndustry": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200
        },
        "customHeadline": {
          "type": "string",
          "minLength": 4,
          "maxLength": 500
        },
        "industryPainPoints": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 2,
            "maxLength": 400
          },
          "minItems": 1,
          "maxLength": 6
        },
        "tailoredValueProps": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 2,
            "maxLength": 400
          },
          "minItems": 1,
          "maxLength": 6
        },
        "recommendedPilotScope": {
          "type": "string",
          "minLength": 6,
          "maxLength": 1200
        },
        "caseStudyHighlight": {
          "type": "string",
          "minLength": 6,
          "maxLength": 1200
        },
        "proposalSummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send"
          ]
        },
        "emailSubject": {
          "type": "string",
          "minLength": 2,
          "maxLength": 300
        },
        "emailBody": {
          "type": "string",
          "minLength": 10,
          "maxLength": 6000
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "request",
        "customHeadline",
        "industryPainPoints",
        "tailoredValueProps",
        "recommendedPilotScope",
        "proposalSummary",
        "emailSubject",
        "emailBody"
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
    "apiName": "GetOutreachFollowUpContext",
    "description": "读取待跟进的外联线程（OutreachThread）、关联客户组织、商机、近期沟通记录与可用销售物料资产，供 AIP 认知跟进 Workflow 使用",
    "parameters": {
      "type": "object",
      "properties": {
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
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
        "thread"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "ValidateOutreachFollowUpProposal",
    "description": "对 Scenario 中暂存的外联跟进提案执行确定性业务、节奏与脱敏校验（Cognitive Workflow validation 门禁）",
    "parameters": {
      "type": "object",
      "properties": {
        "thread": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "OutreachThread"
              ]
            },
            "id": {
              "type": "string",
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
        "thread"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "valid": {
          "type": "boolean"
        },
        "reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "threadId": {
          "type": "string"
        },
        "replyState": {
          "type": [
            "string",
            "null"
          ]
        },
        "cadenceStage": {
          "type": [
            "string",
            "null"
          ]
        },
        "hasStagedDispatch": {
          "type": "boolean"
        }
      },
      "required": [
        "valid",
        "reason",
        "threadId",
        "replyState",
        "cadenceStage",
        "hasStagedDispatch"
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
    "apiName": "ListOutreachThreads",
    "description": "查询外联跟进线程汇总（支持按状态/仅到期筛选）",
    "parameters": {
      "type": "object",
      "properties": {
        "replyState": {
          "type": "string"
        },
        "onlyDue": {
          "type": "boolean"
        }
      },
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "GetSalesCollateralContext",
    "description": "读取定制销售物料需求单（SalesCollateralRequest）、客户组织行业画像、商机痛点与标准弹药库 Asset 模板摘要",
    "parameters": {
      "type": "object",
      "properties": {
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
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
        "request"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "ValidateSalesCollateralProposal",
    "description": "对 Scenario 中暂存的定制 Pitch Deck/公司介绍提案执行确定性产物与外发草稿校验",
    "parameters": {
      "type": "object",
      "properties": {
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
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
        "request"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "valid": {
          "type": "boolean"
        },
        "reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "requestId": {
          "type": "string"
        },
        "status": {
          "type": [
            "string",
            "null"
          ]
        },
        "hasDeliverable": {
          "type": "boolean"
        },
        "hasStagedDispatch": {
          "type": "boolean"
        },
        "artifactExists": {
          "type": "boolean"
        }
      },
      "required": [
        "valid",
        "reason",
        "requestId",
        "status",
        "hasDeliverable",
        "hasStagedDispatch",
        "artifactExists"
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
    "apiName": "ListSalesCollateralRequests",
    "description": "查询所有定制销售物料/Pitch Deck 需求单及产出预览链接",
    "parameters": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string"
        }
      },
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "ProposePostMeetingFollowThrough",
    "description": "在隔离 Scenario 中基于外部客户会议纪要一次性产出：商机下一步更新 + 可选定制 Pitch Deck 需求单 + Tier-2 ExternalDispatch 会后确认邮件草稿",
    "parameters": {
      "type": "object",
      "properties": {
        "evidence": {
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
        "followThroughSummary": {
          "type": "string",
          "minLength": 12,
          "maxLength": 4000
        },
        "updatedOpportunityStage": {
          "type": "string",
          "enum": [
            "research",
            "lead",
            "qualified",
            "proposal",
            "negotiation"
          ]
        },
        "updatedOpportunityNextAction": {
          "type": "string",
          "minLength": 4,
          "maxLength": 1000
        },
        "updatedOpportunityNextActionDue": {
          "type": "string",
          "minLength": 8,
          "maxLength": 40
        },
        "requestCollateralKind": {
          "type": "string",
          "enum": [
            "none",
            "company_intro",
            "pitch_deck",
            "capability_sheet",
            "pilot_proposal",
            "case_study"
          ]
        },
        "collateralPainPointsSummary": {
          "type": "string",
          "minLength": 6,
          "maxLength": 2000
        },
        "dispatchConnector": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gws_gmail",
            "feishu_im"
          ]
        },
        "dispatchOperation": {
          "type": "string",
          "enum": [
            "mail_send",
            "mail_draft",
            "im_send"
          ]
        },
        "recapSubject": {
          "type": "string",
          "minLength": 2,
          "maxLength": 300
        },
        "recapBody": {
          "type": "string",
          "minLength": 15,
          "maxLength": 6000
        },
        "recipientAddressOrChatId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "evidence",
        "followThroughSummary",
        "recapSubject",
        "recapBody"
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
    "apiName": "ScanCrmHygieneAndReferrals",
    "description": "扫描停滞超期商机（lead > 30 天 / qualified > 21 天）与推进至 qualified/proposal/won 的伙伴引荐商机，生成待审阅外联/卫生提案线程",
    "parameters": {
      "type": "object",
      "properties": {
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
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        },
        "leadStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        },
        "qualifiedStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        },
        "maxThreadsPerRun": {
          "type": "integer",
          "minimum": 1,
          "maximum": 20
        }
      },
      "required": [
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
    "apiName": "GeneratePreMeetingBrief",
    "description": "生成会前 30-60 分钟一页客户作战简报（聚合客户组织、118+ 历史活动 Evidence、近期沟通、活跃商机、未决 Decision 与外联状态）",
    "parameters": {
      "type": "object",
      "properties": {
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
        }
      },
      "required": [
        "organization"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "GetMeetingFollowThroughContext",
    "description": "读取待跟进的客户会议纪要 Evidence 及关联组织、商机、历史证据与可用销售弹药库，供 PostMeetingFollowThroughWorkflow 使用",
    "parameters": {
      "type": "object",
      "properties": {
        "evidence": {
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
        }
      },
      "required": [
        "evidence"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "ValidatePostMeetingFollowThrough",
    "description": "对 Scenario 中暂存的会后跟进三件套提案执行确定性业务与脱敏校验",
    "parameters": {
      "type": "object",
      "properties": {
        "evidence": {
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
        }
      },
      "required": [
        "evidence"
      ],
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "properties": {
        "valid": {
          "type": "boolean"
        },
        "reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "evidenceId": {
          "type": "string"
        },
        "meetingFollowThroughStatus": {
          "type": [
            "string",
            "null"
          ]
        },
        "hasStagedDispatch": {
          "type": "boolean"
        }
      },
      "required": [
        "valid",
        "reason",
        "evidenceId",
        "meetingFollowThroughStatus",
        "hasStagedDispatch"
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
    "apiName": "AnalyzeCrmPipelineHygiene",
    "description": "分析商机池停滞风险（lead > 30 天 / qualified > 21 天）与伙伴/VC 引荐进展同步候选项（供晨报与经营复盘使用）",
    "parameters": {
      "type": "object",
      "properties": {
        "asOfIso": {
          "type": "string",
          "format": "date-time"
        },
        "leadStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        },
        "qualifiedStagnantDays": {
          "type": "integer",
          "minimum": 7,
          "maximum": 180
        }
      },
      "additionalProperties": false
    },
    "returns": {
      "type": "object",
      "additionalProperties": true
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
    "apiName": "MarkSalesCollateralDelivered",
    "description": "将已通过外部渠道（如手动邮件/微信）实际交付的定制物料需求单（SalesCollateralRequest）核销为 delivered 并记录交付回执",
    "parameters": {
      "type": "object",
      "properties": {
        "request": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
            "id": {
              "type": "string",
              "minLength": 1,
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
        "deliveryChannel": {
          "type": "string",
          "enum": [
            "feishu_mail",
            "gmail",
            "feishu_im",
            "wechat",
            "manual"
          ]
        },
        "deliverySummary": {
          "type": "string",
          "minLength": 4,
          "maxLength": 4000
        },
        "evidenceRef": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300
        }
      },
      "required": [
        "request",
        "expectedRevision",
        "deliverySummary"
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
    "apiName": "ReadCommIntakeSnapshot",
    "description": "D1 Pipeline Backing DataSource 读取器：用于 CommIntakeSource 四渠道沟通快照摄入",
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
    "apiName": "ReadMeetingMinutesSnapshot",
    "description": "D1 Pipeline Backing DataSource 读取器：用于 MeetingMinutesSource 飞书妙记与已完成客户会议证据摄入",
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
    "apiName": "DismissCommunicationIntake",
    "description": "关闭指定误归档的沟通待决，不触发对外联络",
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
        "expectedIntakeRevision": {
          "type": "integer",
          "minimum": 1
        },
        "expectedDecisionRevision": {
          "type": "integer",
          "minimum": 1
        },
        "disposition": {
          "type": "string",
          "enum": [
            "private_only",
            "no_action"
          ]
        }
      },
      "required": [
        "intake",
        "decision",
        "expectedIntakeRevision",
        "expectedDecisionRevision",
        "disposition"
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
    "apiName": "RunOpportunityQualificationPlaybook",
    "description": "执行商机推进手册：沿图谱解析关联项目/组织/负责人，按 ctx.now 动态创建范围核验 WorkItem 与进展 Evidence。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Opportunity"
            },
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
        "playbookVersion": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        }
      },
      "required": [
        "opportunity"
      ]
    },
    "returns": {
      "type": "object",
      "properties": {
        "opportunityId": {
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
        "evidenceId": {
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
        "Opportunity",
        "Project",
        "Person",
        "Organization",
        "WorkItem",
        "Evidence"
      ],
      "linkTypes": [
        "ProjectOpportunity",
        "OpportunityOwnerPerson",
        "OpportunityOrganization",
        "WorkItemProject",
        "WorkItemOwnerPerson",
        "EvidenceOpportunity",
        "EvidenceOrganization"
      ]
    }
  },
  {
    "apiName": "ScoreCommunicationIntakePriority",
    "description": "通过 Foundry ctx.compute.invoke() 调用已绑定不可变模型 crm_intake_priority_scorer 对沟通线索做无泄漏商业优先级评分，返回校准概率、0–100 优先级分数、建议泳道、特征归因及 computeInvocationId",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "intake": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "CommunicationIntake"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "intake"
      ]
    },
    "returns": {
      "type": "object",
      "properties": {
        "intakeId": { "type": "string" },
        "computeInvocationId": { "type": "string" },
        "endpointId": { "type": "string" },
        "endpointRid": { "type": "string" },
        "modelName": { "type": "string" },
        "modelVersion": { "type": "string" },
        "artifactDigest": { "type": "string" },
        "calibratedProbability": { "type": "number" },
        "rawProbability": { "type": "number" },
        "priorityScore": { "type": "number" },
        "recommendedTriageLane": { "type": "string" },
        "decisionThreshold": { "type": "number" },
        "topAttributions": { "type": "array", "items": { "type": "object" } },
        "durationMs": { "type": "number" }
      },
      "required": [
        "intakeId",
        "computeInvocationId",
        "modelName",
        "modelVersion",
        "artifactDigest",
        "calibratedProbability",
        "priorityScore",
        "recommendedTriageLane",
        "topAttributions"
      ]
    },
    "dependencies": {
      "objectTypes": [
        "CommunicationIntake",
        "Organization",
        "Opportunity"
      ],
      "linkTypes": [
        "CommunicationIntakeOrganization",
        "CommunicationIntakeOpportunity"
      ]
    }
  },
  {
    "apiName": "ScoreOpportunityPriority",
    "description": "通过 Foundry ctx.compute.invoke() 调用已绑定不可变模型 crm_opportunity_priority_scorer 对商机做冷启动互动/推进倾向评分，显式隔离历史 BOSS 面试与招聘记录并返回不确定性区间、冷启动声明及 computeInvocationId",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Opportunity"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "opportunity"
      ]
    },
    "returns": {
      "type": "object",
      "properties": {
        "opportunityId": { "type": "string" },
        "computeInvocationId": { "type": "string" },
        "endpointId": { "type": "string" },
        "endpointRid": { "type": "string" },
        "modelName": { "type": "string" },
        "modelVersion": { "type": "string" },
        "artifactDigest": { "type": "string" },
        "commercialSegment": { "type": "string" },
        "isHistoricalJobInterviewLost": { "type": "boolean" },
        "engagementProb": { "type": "number" },
        "priorityScore": { "type": "number" },
        "priorityBand": { "type": "string" },
        "uncertaintyInterval": { "type": "object" },
        "coldStartNotice": { "type": "string" },
        "topAttributions": { "type": "array", "items": { "type": "object" } },
        "durationMs": { "type": "number" }
      },
      "required": [
        "opportunityId",
        "computeInvocationId",
        "modelName",
        "modelVersion",
        "artifactDigest",
        "commercialSegment",
        "isHistoricalJobInterviewLost",
        "engagementProb",
        "priorityScore",
        "priorityBand",
        "uncertaintyInterval",
        "coldStartNotice",
        "topAttributions"
      ]
    },
    "dependencies": {
      "objectTypes": [
        "Opportunity",
        "Organization",
        "OutreachThread",
        "OutreachThreadStateLog",
        "CommunicationIntake",
        "Evidence"
      ],
      "linkTypes": [
        "OpportunityOrganization",
        "OutreachThreadOpportunity",
        "CommunicationIntakeOpportunity",
        "EvidenceOpportunity"
      ]
    }
  },
  {
    "apiName": "RecordCommunicationIntakePriorityScore",
    "description": "执行 crm_intake_priority_scorer 并将 computeInvocationId 与不可变模型评分结果写入 CommunicationIntake",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "intake": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "CommunicationIntake"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "intake"
      ]
    },
    "returns": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "type": {
          "const": "CommunicationIntake"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "type",
        "id"
      ]
    },
    "edits": true,
    "dependencies": {
      "objectTypes": [
        "CommunicationIntake",
        "Organization",
        "Opportunity"
      ],
      "linkTypes": [
        "CommunicationIntakeOrganization",
        "CommunicationIntakeOpportunity"
      ]
    }
  },
  {
    "apiName": "RecordOpportunityPriorityScore",
    "description": "执行 crm_opportunity_priority_scorer 并将 computeInvocationId 与不可变模型评分结果写入 Opportunity",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "const": "Opportunity"
            },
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
        "endpointName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "idempotencyKey": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "opportunity"
      ]
    },
    "returns": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "type": {
          "const": "Opportunity"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "type",
        "id"
      ]
    },
    "edits": true,
    "dependencies": {
      "objectTypes": [
        "Opportunity",
        "Organization",
        "OutreachThread",
        "OutreachThreadStateLog",
        "CommunicationIntake",
        "Evidence"
      ],
      "linkTypes": [
        "OpportunityOrganization",
        "OutreachThreadOpportunity",
        "CommunicationIntakeOpportunity",
        "EvidenceOpportunity"
      ]
    }
  },
  {
    "apiName": "CancelSalesCollateralRequest",
    "description": "取消或驳回未交付的销售物料需求单并同步关闭未发出的草稿动作单",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "request": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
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
        }
      },
      "required": [
        "request",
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
    "apiName": "CanCancelSalesCollateralRequest",
    "description": "校验销售物料需求单尚未进入终态（delivered / rejected）",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "request": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "SalesCollateralRequest"
              ]
            },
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
        "request"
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
  },
  {
    "apiName": "RetractEvidence",
    "description": "撤回或替代 MDN 自建证据并阻断待处理误触发信号",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "evidence": {
          "type": "object",
          "additionalProperties": false,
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
        "supersededBy": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "evidence",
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
    "apiName": "CanRetractEvidence",
    "description": "校验目标证据非外部数据源权威对象且未处于 revoked / superseded",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "evidence": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "supersededBy": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        }
      },
      "required": [
        "evidence"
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
  },
  {
    "apiName": "MergePersons",
    "description": "归并跨渠道重复联系人并迁移组织关系与历史别名",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "sourcePerson": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "sourceExpectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetPerson": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "targetExpectedRevision": {
          "type": "integer",
          "minimum": 1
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
        },
        "targetPersonCategory": {
          "type": "string",
          "enum": [
            "client_contact",
            "client_decision_maker",
            "referrer",
            "partner_candidate",
            "team_member",
            "vendor_contact",
            "peer_community",
            "candidate",
            "other"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2000
        }
      },
      "required": [
        "sourcePerson",
        "sourceExpectedRevision",
        "targetPerson",
        "targetExpectedRevision"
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
    "apiName": "CanMergePersons",
    "description": "校验源/目标联系人互斥且有效，可选治理决定已定案",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "sourcePerson": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "targetPerson": {
          "type": "object",
          "additionalProperties": false,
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
        "sourcePerson",
        "targetPerson"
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
  },
  {
    "apiName": "ReopenOpportunity",
    "description": "对终态商机（lost / won）执行带审计理由的受控重开",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "expectedRevision": {
          "type": "integer",
          "minimum": 1
        },
        "targetStage": {
          "type": "string",
          "enum": [
            "research",
            "lead",
            "qualified",
            "proposal",
            "negotiation"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 6,
          "maxLength": 2000
        },
        "nextAction": {
          "type": "string",
          "minLength": 2,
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
        "opportunity",
        "expectedRevision",
        "targetStage",
        "reason",
        "nextAction"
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
    "apiName": "CanReopenOpportunity",
    "description": "校验商机当前处于终态（lost / won）且目标阶段合法",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "opportunity": {
          "type": "object",
          "additionalProperties": false,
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
          ]
        },
        "targetStage": {
          "type": "string",
          "enum": [
            "research",
            "lead",
            "qualified",
            "proposal",
            "negotiation"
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
        "opportunity",
        "targetStage"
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

export const crmDataSources = [
  {
    "apiName": "CrmOrganizationSource",
    "objectType": "Organization",
    "function": "ReadCrmOrganizationSnapshot",
    "properties": {
      "id": "id",
      "name": "name",
      "orgRole": "orgRole",
      "aliases": "aliases",
      "partnerType": "partnerType",
      "customerStatus": "customerStatus",
      "partnerStatus": "partnerStatus",
      "industry": "industry",
      "sourceChannel": "sourceChannel",
      "customerType": "customerType",
      "cooperationMode": "cooperationMode",
      "notes": "notes",
      "sourceSystem": "sourceSystem",
      "sourceId": "sourceId",
      "sourceVersion": "sourceVersion",
      "occurredAt": "occurredAt"
    }
  },
  {
    "apiName": "CrmPersonSource",
    "objectType": "Person",
    "function": "ReadCrmPersonSnapshot",
    "properties": {
      "id": "id",
      "name": "name",
      "roleTitle": "roleTitle",
      "contactValidity": "contactValidity",
      "channelRef": "channelRef",
      "sourceSystem": "sourceSystem",
      "sourceId": "sourceId",
      "sourceVersion": "sourceVersion",
      "occurredAt": "occurredAt"
    }
  },
  {
    "apiName": "CommIntakeSource",
    "objectType": "CommunicationIntake",
    "function": "ReadCommIntakeSnapshot",
    "properties": {
      "id": "id",
      "name": "name",
      "channel": "channel",
      "triageState": "triageState",
      "relationshipClass": "relationshipClass",
      "sellerSide": "sellerSide",
      "actionableSales": "actionableSales",
      "confidence": "confidence",
      "projectKey": "projectKey",
      "peerLabel": "peerLabel",
      "peerFingerprint": "peerFingerprint",
      "topicSummary": "topicSummary",
      "classifierMode": "classifierMode",
      "dataScope": "dataScope",
      "proposedNextAction": "proposedNextAction",
      "targetOpportunityRevision": "targetOpportunityRevision",
      "triageReason": "triageReason",
      "direction": "direction",
      "threadRef": "threadRef",
      "lastOutboundAt": "lastOutboundAt",
      "lastInboundAt": "lastInboundAt",
      "replyState": "replyState",
      "collateralIntent": "collateralIntent",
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
    "apiName": "MeetingMinutesSource",
    "objectType": "Evidence",
    "function": "ReadMeetingMinutesSnapshot",
    "properties": {
      "relationshipReview": "relationshipReview",
      "id": "id",
      "name": "name",
      "kind": "kind",
      "meetingFollowThroughStatus": "meetingFollowThroughStatus",
      "sourceRef": "sourceRef",
      "sourceVersion": "sourceVersion",
      "occurredAt": "occurredAt",
      "recordedAt": "recordedAt",
      "sourceSystem": "sourceSystem",
      "sourceId": "sourceId",
      "confirmationState": "confirmationState",
      "notes": "notes",
      "matchedOrganizationId": "matchedOrganizationId",
      "matchedOpportunityId": "matchedOpportunityId"
    }
  }
];

export const opportunityMachinery = {
  "states": [
    {
      "name": "research",
      "dwellSeconds": 1209600
    },
    {
      "name": "lead",
      "dwellSeconds": 1209600
    },
    {
      "name": "qualified",
      "dwellSeconds": 864000
    },
    {
      "name": "proposal",
      "dwellSeconds": 604800
    },
    {
      "name": "negotiation",
      "dwellSeconds": 604800
    },
    {
      "name": "won",
      "terminal": true
    },
    {
      "name": "lost",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "research",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "lead",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "lead",
      "action": "ApplyCrmSalesSignal"
    },
    {
      "from": null,
      "to": "qualified",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "proposal",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "negotiation",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "won",
      "action": "RecordOpportunity"
    },
    {
      "from": null,
      "to": "lost",
      "action": "RecordOpportunity"
    },
    {
      "from": "research",
      "to": "lead",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "research",
      "to": "qualified",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "research",
      "to": "proposal",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "research",
      "to": "negotiation",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "research",
      "to": "won",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "research",
      "to": "lost",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "qualified",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "proposal",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "negotiation",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "won",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "lost",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lead",
      "to": "research",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "qualified",
      "to": "proposal",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "qualified",
      "to": "negotiation",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "qualified",
      "to": "won",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "qualified",
      "to": "lost",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "qualified",
      "to": "lead",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "proposal",
      "to": "negotiation",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "proposal",
      "to": "won",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "proposal",
      "to": "lost",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "proposal",
      "to": "qualified",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "negotiation",
      "to": "won",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "negotiation",
      "to": "lost",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "negotiation",
      "to": "proposal",
      "action": "AdvanceOpportunityStage",
      "execution": {
        "subject": "opportunity"
      }
    },
    {
      "from": "lost",
      "to": "research",
      "action": "ReopenOpportunity"
    },
    {
      "from": "lost",
      "to": "lead",
      "action": "ReopenOpportunity"
    },
    {
      "from": "lost",
      "to": "qualified",
      "action": "ReopenOpportunity"
    },
    {
      "from": "lost",
      "to": "proposal",
      "action": "ReopenOpportunity"
    },
    {
      "from": "lost",
      "to": "negotiation",
      "action": "ReopenOpportunity"
    },
    {
      "from": "won",
      "to": "proposal",
      "action": "ReopenOpportunity"
    },
    {
      "from": "won",
      "to": "negotiation",
      "action": "ReopenOpportunity"
    }
  ],
  "metrics": {
    "node": {
      "label": "预计商机金额",
      "aggregation": {
        "op": "sum",
        "property": "amount"
      },
      "decimals": 0,
      "unit": "USD",
      "colors": [
        {
          "min": 0,
          "color": "red"
        },
        {
          "min": 50000,
          "color": "amber"
        },
        {
          "min": 200000,
          "color": "green"
        }
      ]
    },
    "edge": {
      "label": "阶段推进次数",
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

export const communicationIntakeMachinery = {
  "states": [
    {
      "name": "ingested",
      "dwellSeconds": 1800
    },
    {
      "name": "signal_submitted",
      "terminal": true
    },
    {
      "name": "decision_escalated",
      "dwellSeconds": 172800
    },
    {
      "name": "archived_noise",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "ingested"
    },
    {
      "from": "ingested",
      "to": "signal_submitted",
      "action": "TriageCommunicationIntake",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "ingested",
      "to": "decision_escalated",
      "action": "TriageCommunicationIntake",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "ingested",
      "to": "archived_noise",
      "action": "TriageCommunicationIntake",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "decision_escalated",
      "to": "archived_noise",
      "action": "DismissCommunicationIntake",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "decision_escalated",
      "to": "signal_submitted",
      "action": "ProposeCommunicationIntakeConsultation",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "decision_escalated",
      "to": "archived_noise",
      "action": "ProposeCommunicationIntakeConsultation",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "decision_escalated",
      "to": "decision_escalated",
      "action": "ProposeCommunicationIntakeConsultation",
      "execution": {
        "subject": "intake"
      }
    },
    {
      "from": "decision_escalated",
      "to": "archived_noise",
      "action": "ResolveDecision"
    },
    {
      "from": "decision_escalated",
      "to": "signal_submitted",
      "action": "ResolveDecision"
    }
  ],
  "subprocesses": [
    {
      "link": "escalatedDecision",
      "process": "DecisionStatusLog"
    }
  ],
  "metrics": {
    "node": {
      "label": "分诊阶段线索数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "条",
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
    },
    "edge": {
      "label": "线索分诊流转次数",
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

export const outreachThreadMachinery = {
  "states": [
    {
      "name": "awaiting_reply",
      "dwellSeconds": 259200
    },
    {
      "name": "follow_up_due",
      "dwellSeconds": 43200
    },
    {
      "name": "follow_up_proposed",
      "dwellSeconds": 86400
    },
    {
      "name": "follow_up_sent",
      "dwellSeconds": 345600
    },
    {
      "name": "replied",
      "dwellSeconds": 1209600
    },
    {
      "name": "dormant",
      "terminal": true
    },
    {
      "name": "bounced",
      "terminal": true
    },
    {
      "name": "closed",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "awaiting_reply",
      "action": "UpsertOutreachThread"
    },
    {
      "from": null,
      "to": "awaiting_reply",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": null,
      "to": "replied",
      "action": "UpsertOutreachThread"
    },
    {
      "from": null,
      "to": "replied",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": null,
      "to": "follow_up_due",
      "action": "ScanDueOutreachAndOpportunities"
    },
    {
      "from": null,
      "to": "follow_up_due",
      "action": "ScanCrmHygieneAndReferrals"
    },
    {
      "from": null,
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "awaiting_reply",
      "to": "follow_up_due",
      "action": "ScanDueOutreachAndOpportunities"
    },
    {
      "from": "awaiting_reply",
      "to": "follow_up_due",
      "action": "CheckOutreachSilence",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "awaiting_reply",
      "to": "awaiting_reply",
      "action": "CheckOutreachSilence",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "awaiting_reply",
      "to": "follow_up_sent",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "awaiting_reply",
      "to": "bounced",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_sent",
      "to": "follow_up_due",
      "action": "ScanDueOutreachAndOpportunities"
    },
    {
      "from": "follow_up_sent",
      "to": "follow_up_due",
      "action": "CheckOutreachSilence",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "follow_up_sent",
      "to": "follow_up_sent",
      "action": "CheckOutreachSilence",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "follow_up_sent",
      "to": "awaiting_reply",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_sent",
      "to": "bounced",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_sent",
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_due",
      "to": "follow_up_proposed",
      "action": "ProposeOutreachFollowUp",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "follow_up_due",
      "to": "dormant",
      "action": "ProposeOutreachFollowUp",
      "execution": {
        "subject": "thread"
      }
    },
    {
      "from": "follow_up_due",
      "to": "follow_up_proposed",
      "action": "MergeOutreachFollowUpProposal"
    },
    {
      "from": "follow_up_due",
      "to": "dormant",
      "action": "MergeOutreachFollowUpProposal"
    },
    {
      "from": "follow_up_due",
      "to": "awaiting_reply",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_due",
      "to": "awaiting_reply",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "follow_up_due",
      "to": "follow_up_sent",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_due",
      "to": "bounced",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_due",
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_proposed",
      "to": "follow_up_sent",
      "action": "RecordExternalDispatchReceipt"
    },
    {
      "from": "follow_up_proposed",
      "to": "follow_up_sent",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_proposed",
      "to": "awaiting_reply",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_proposed",
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "awaiting_reply",
      "to": "replied",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "awaiting_reply",
      "to": "replied",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "follow_up_due",
      "to": "replied",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_due",
      "to": "replied",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "follow_up_proposed",
      "to": "replied",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_proposed",
      "to": "replied",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "follow_up_sent",
      "to": "replied",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_sent",
      "to": "replied",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "replied",
      "to": "awaiting_reply",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "replied",
      "to": "awaiting_reply",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "replied",
      "to": "follow_up_sent",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": "replied",
      "to": "follow_up_sent",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "replied",
      "to": "follow_up_due",
      "action": "ScanDueOutreachAndOpportunities"
    },
    {
      "from": "replied",
      "to": "dormant",
      "action": "ScanDueOutreachAndOpportunities"
    },
    {
      "from": "replied",
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "awaiting_reply",
      "to": "closed",
      "action": "UpsertOutreachThread"
    },
    {
      "from": "follow_up_sent",
      "to": "dormant",
      "action": "ScanDueOutreachAndOpportunities"
    }
  ],
  "metrics": {
    "node": {
      "label": "外联线程数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "条",
      "colors": [
        {
          "min": 0,
          "color": "green"
        },
        {
          "min": 10,
          "color": "amber"
        },
        {
          "min": 25,
          "color": "red"
        }
      ]
    },
    "edge": {
      "label": "状态流转次数",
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
          "min": 10,
          "color": "amber"
        },
        {
          "min": 25,
          "color": "red"
        }
      ]
    }
  }
};

export const salesCollateralMachinery = {
  "states": [
    {
      "name": "requested",
      "dwellSeconds": 14400
    },
    {
      "name": "generating",
      "dwellSeconds": 3600
    },
    {
      "name": "proposed",
      "dwellSeconds": 86400
    },
    {
      "name": "approved",
      "dwellSeconds": 43200
    },
    {
      "name": "delivered",
      "terminal": true
    },
    {
      "name": "rejected",
      "terminal": true
    }
  ],
  "transitions": [
    {
      "from": null,
      "to": "requested",
      "action": "RequestSalesCollateral"
    },
    {
      "from": null,
      "to": "requested",
      "action": "TriageCommunicationIntake"
    },
    {
      "from": null,
      "to": "requested",
      "action": "ProposeCommunicationIntakeConsultation"
    },
    {
      "from": null,
      "to": "requested",
      "action": "ProposePostMeetingFollowThrough"
    },
    {
      "from": "requested",
      "to": "generating",
      "action": "ProposeTailoredSalesCollateral",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "generating",
      "to": "proposed",
      "action": "ProposeTailoredSalesCollateral",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "requested",
      "to": "proposed",
      "action": "ProposeTailoredSalesCollateral",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "proposed",
      "to": "approved",
      "action": "MergeSalesCollateralProposal",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "approved",
      "to": "delivered",
      "action": "MarkSalesCollateralDelivered",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "approved",
      "to": "delivered",
      "action": "RecordExternalDispatchReceipt"
    },
    {
      "from": "proposed",
      "to": "delivered",
      "action": "MarkSalesCollateralDelivered",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "requested",
      "to": "delivered",
      "action": "MarkSalesCollateralDelivered",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "proposed",
      "to": "delivered",
      "action": "RecordExternalDispatchReceipt"
    },
    {
      "from": "requested",
      "to": "rejected",
      "action": "CancelSalesCollateralRequest",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "generating",
      "to": "rejected",
      "action": "CancelSalesCollateralRequest",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "proposed",
      "to": "rejected",
      "action": "CancelSalesCollateralRequest",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "approved",
      "to": "rejected",
      "action": "CancelSalesCollateralRequest",
      "execution": {
        "subject": "request"
      }
    },
    {
      "from": "proposed",
      "to": "rejected",
      "action": "MergeSalesCollateralProposal",
      "execution": {
        "subject": "request"
      }
    }
  ],
  "metrics": {
    "node": {
      "label": "定制物料单数",
      "aggregation": {
        "op": "count"
      },
      "decimals": 0,
      "unit": "单",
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
      "label": "流转次数",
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

const ORG_ACTIVE_STATUSES = ['target', 'contacted', 'proposal_sent', 'negotiation', 'signed', 'paused'];
const ORG_ALL_STATUSES = [...ORG_ACTIVE_STATUSES, 'disqualified', 'churned'];

export const organizationCustomerMachinery = {
  "states": [
    { "name": "target", "dwellSeconds": 2592000 },
    { "name": "contacted", "dwellSeconds": 1209600 },
    { "name": "proposal_sent", "dwellSeconds": 1209600 },
    { "name": "negotiation", "dwellSeconds": 1209600 },
    { "name": "signed", "dwellSeconds": 7776000 },
    { "name": "paused", "dwellSeconds": 2592000 },
    { "name": "disqualified", "terminal": true },
    { "name": "churned", "terminal": true }
  ],
  "transitions": [
    ...ORG_ALL_STATUSES.map(to => ({ from: null, to })),
    ...ORG_ALL_STATUSES.map(to => ({ from: null, to, action: "RegisterOrganization" })),
    ...ORG_ACTIVE_STATUSES.flatMap(from =>
      ORG_ALL_STATUSES.map(to => ({
        from,
        to,
        action: "UpdateOrganizationProfile",
      })),
    ),
    ...ORG_ACTIVE_STATUSES.map(from => ({
      from,
      to: "churned",
      action: "MergeOrganizations",
    })),
  ],
  "metrics": {
    "node": {
      "label": "组织客户状态数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "家",
      "colors": [{ "min": 0, "color": "green" }, { "min": 30, "color": "amber" }, { "min": 80, "color": "red" }]
    },
    "edge": {
      "label": "客户状态流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 15, "color": "amber" }, { "min": 40, "color": "red" }]
    }
  }
};

export const evidenceMeetingFollowThroughMachinery = {
  "states": [
    { "name": "pending", "dwellSeconds": 86400 },
    { "name": "proposed", "dwellSeconds": 86400 },
    { "name": "completed", "terminal": true },
    { "name": "skipped", "terminal": true }
  ],
  "transitions": [
    { "from": null, "to": "pending" },
    { "from": null, "to": "pending", "action": "RecordEvidence" },
    { "from": null, "to": "skipped", "action": "RecordEvidence" },
    { "from": "pending", "to": "proposed", "action": "ProposePostMeetingFollowThrough", "execution": { "subject": "evidence" } },
    { "from": "proposed", "to": "proposed", "action": "ProposePostMeetingFollowThrough", "execution": { "subject": "evidence" } },
    { "from": "pending", "to": "skipped", "action": "ProposePostMeetingFollowThrough", "execution": { "subject": "evidence" } },
    { "from": "pending", "to": "completed", "action": "MergePostMeetingFollowThrough", "execution": { "subject": "evidence" } },
    { "from": "proposed", "to": "completed", "action": "MergePostMeetingFollowThrough", "execution": { "subject": "evidence" } },
    { "from": "proposed", "to": "skipped", "action": "MergePostMeetingFollowThrough", "execution": { "subject": "evidence" } }
  ],
  "metrics": {
    "node": {
      "label": "会后跟进证据数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "条",
      "colors": [{ "min": 0, "color": "green" }, { "min": 10, "color": "amber" }, { "min": 30, "color": "red" }]
    },
    "edge": {
      "label": "会后跟进流转次数",
      "aggregation": { "op": "count" },
      "decimals": 0,
      "unit": "次",
      "colors": [{ "min": 0, "color": "green" }, { "min": 5, "color": "amber" }, { "min": 15, "color": "red" }]
    }
  }
};
