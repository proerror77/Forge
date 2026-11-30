import {
  PERSONAL_DISPATCH_TERMINAL_STATUSES,
  PERSONAL_MEDIA_LEGAL_TRANSITIONS,
  PERSONAL_MEDIA_TERMINAL_STATUSES,
  PERSONAL_SCHEDULE_LEGAL_TRANSITIONS,
  PERSONAL_SCHEDULE_TERMINAL_STATUSES,
  PERSONAL_SUBSCRIPTION_LEGAL_TRANSITIONS,
  PERSONAL_SUBSCRIPTION_TERMINAL_STATUSES,
  PERSONAL_TASK_TERMINAL_STATUSES,
} from './implementation.mjs';

export {
  PERSONAL_DISPATCH_TERMINAL_STATUSES,
  PERSONAL_MEDIA_LEGAL_TRANSITIONS,
  PERSONAL_MEDIA_TERMINAL_STATUSES,
  PERSONAL_SCHEDULE_LEGAL_TRANSITIONS,
  PERSONAL_SCHEDULE_TERMINAL_STATUSES,
  PERSONAL_SUBSCRIPTION_LEGAL_TRANSITIONS,
  PERSONAL_SUBSCRIPTION_TERMINAL_STATUSES,
  PERSONAL_TASK_TERMINAL_STATUSES,
};

const text = { type: 'string', minLength: 1, maxLength: 2000 };
const longText = { type: 'string', minLength: 1, maxLength: 8000 };
const id = { type: 'string', minLength: 1, maxLength: 200 };
const key = { ...id, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 1 };
const bool = { type: 'boolean' };
const stringArray = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 30 };
const choices = (...values) => ({ type: 'string', enum: values });

const record = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(name => !optional.includes(name)),
  additionalProperties: false,
});
const ref = type => record({ type: type ? choices(type) : id, id });
const nullableText = { type: ['string', 'null'] };
const nullableRef = type => ({ anyOf: [ref(type), { type: 'null' }] });

// Controlled vocabularies
const personalScheduleKind = choices(
  'personal_booking',
  'personal_appointment',
  'personal_travel',
  'personal_activity',
  'family_event',
);
const personalScheduleStatus = choices('tentative', 'confirmed', 'synced', 'completed', 'cancelled');
const calendarSyncState = choices('pending', 'synced', 'skipped', 'failed', 'cancelled');
const calendarProvider = choices('feishu_primary', 'google_primary');
const sourceChannel = choices(
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
  'sms',
  'phone_notif',
  'feishu_calendar',
  'hermes_migration',
  'quark_tracker',
  'manual',
);

const personalTaskStatus = choices('open', 'in_progress', 'completed', 'cancelled');

const contactRelationship = choices(
  'family',
  'partner',
  'close_friend',
  'friend',
  'pet_buddy',
  'hobby_buddy',
  'service_provider',
  'acquaintance',
);

const circleCategory = choices(
  'muay_thai_fitness',
  'dog_walking',
  'camping_outdoor',
  'skiing_surf_dive',
  'social_dining',
  'investing_hobby',
  'home_community',
  'other',
);
const circleStatus = choices('active', 'occasional', 'archived');

const petSpecies = choices('dog', 'cat', 'other');
const petCareStatus = choices('healthy', 'vaccine_due', 'license_due', 'grooming_due', 'vet_followup');

const subscriptionCategory = choices(
  'ai_tool',
  'cloud_vps',
  'apple_icloud',
  'telecom_esim',
  'social_api',
  'productivity',
  'entertainment',
  'payment_card',
  'other',
);
const subscriptionStatus = choices(
  'active',
  'watch',
  'cancel_pending',
  'payment_failed',
  'paused',
  'cancelled',
  'resolved',
);
const priorityLevel = choices('P0', 'P1', 'P2', 'normal');

const placeKind = choices(
  'restaurant',
  'bar_cafe',
  'campground',
  'gym_dojo',
  'park_dog_walk',
  'clinic_therapy',
  'travel_spot',
  'venue',
  'other',
);
const placeVisitStatus = choices('wishlist', 'visited', 'regular_favorite', 'avoid');

const homeAssetKind = choices(
  'heating_hvac',
  'smart_home',
  'appliance',
  'property_repair',
  'vehicle',
  'other',
);
const homeMaintenanceStatus = choices('open', 'scheduled', 'waiting_vendor', 'completed', 'monitoring');

const healthKind = choices(
  'bone_setting_therapy',
  'muay_thai_training',
  'medical_checkup',
  'recovery_note',
  'sleep_nutrition',
  'other',
);
const healthLogStatus = choices('planned', 'completed', 'followup_needed');

const mediaKind = choices('tv_series', 'movie', 'variety', 'korean_drama', 'anime', 'documentary');
const mediaWatchStatus = choices(
  'tracking',
  'available_in_quark',
  'candidate_wanted',
  'completed',
  'paused',
  'dropped',
);

const financeKind = choices(
  'income_expense',
  'ai_spend',
  'trading_observation',
  'budget_reminder',
  'asset_note',
);

const externalConnector = choices(
  'feishu_calendar',
  'feishu_im',
  'feishu_mail',
  'feishu_task',
  'feishu_docs',
  'feishu_drive',
  'gws_calendar',
  'gws_gmail',
  'gws_drive',
);
const externalOperation = choices(
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'calendar_invite',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'mail_send',
  'self_notify',
  'im_send',
  'doc_create',
  'drive_create_folder',
  'drive_share',
);
const governanceTier = choices('tier1_auto', 'tier2_hitl');
const dispatchStatus = choices(
  'draft',
  'pending_approval',
  'approved',
  'queued',
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
);

export const sharedProperties = [
  {
    apiName: 'id',
    description: '稳定标识',
    schema: id,
    required: true,
    typeClasses: [{ kind: 'identity', name: 'primary-key' }],
    renderHints: { prominent: true, group: 'identity' },
  },
  {
    apiName: 'name',
    description: '显示名称',
    schema: text,
    required: true,
    typeClasses: [{ kind: 'identity', name: 'display-title' }],
    renderHints: { prominent: true, group: 'identity' },
  },
  {
    apiName: 'recordedAt',
    description: '首次记录时间',
    schema: timestamp,
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'updatedAt',
    description: '最后更新时间',
    schema: timestamp,
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
];

const sharedProp = (sharedProperty, required = false) => ({ sharedProperty, required });
const prop = (description, schema, required = false, meta = {}) => ({ description, schema, required, ...meta });
const statusMeta = (group, prominent = true) => ({
  typeClasses: [
    { kind: 'hubble', name: 'status' },
    { kind: 'formatting', name: 'badge' },
  ],
  renderHints: { badge: true, prominent, group },
});
const dateMeta = (group, prominent = true) => ({
  typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  format: { kind: 'date', locale: 'zh-CN' },
  renderHints: { prominent, group },
});

const provenanceProps = {
  recordedAt: sharedProp('recordedAt', false),
  updatedAt: sharedProp('updatedAt', false),
};

export const interfaceTypes = [
  {
    apiName: 'ProvenanceTracked',
    description: '个人本体统一时间戳追踪接口',
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'provenance' },
    properties: {
      recordedAt: sharedProp('recordedAt', false),
      updatedAt: sharedProp('updatedAt', false),
    },
    optionalProperties: [],
    links: {},
    actions: {},
  },
];

const provenanceMapping = () => ({
  properties: { recordedAt: 'recordedAt', updatedAt: 'updatedAt' },
  links: {},
  actions: {},
});

const object = (apiName, displayName, description, properties, meta) => ({
  apiName,
  displayName,
  description,
  primaryKey: 'id',
  titleProperty: 'name',
  properties: {
    id: sharedProp('id', true),
    name: sharedProp('name', true),
    ...properties,
  },
  interfaces: { ProvenanceTracked: provenanceMapping() },
  ...meta,
});

const objects = [
  // 1. PersonalScheduleEvent
  object('PersonalScheduleEvent', '私人行程', '独立物理隔离于 MDNCompany 之外的个人行程记录（餐厅、正骨、旅行、赛事、露营、朋友聚会等）', {
    eventKind: prop('私人行程分类', personalScheduleKind, true, statusMeta('schedule', true)),
    status: prop('私人行程状态', personalScheduleStatus, true, statusMeta('schedule', true)),
    startAt: prop('开始时间（ISO-8601）', timestamp, true, dateMeta('schedule', true)),
    endAt: prop('结束时间（ISO-8601）', timestamp, false, dateMeta('schedule', true)),
    location: prop('地点', text, false, { renderHints: { group: 'schedule' } }),
    notes: prop('行程备注或取消原因', longText, false, { renderHints: { prominent: true, group: 'schedule' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    externalCalendarProvider: prop('同步外部日历提供方', calendarProvider, false, statusMeta('calendar', false)),
    externalCalendarEventId: prop('外部日历事件 ID', id, false, { renderHints: { group: 'calendar' } }),
    calendarSyncState: prop('日历同步状态', calendarSyncState, true, statusMeta('calendar', true)),
    dedupeKey: prop('去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'personal', icon: 'calendar' },
  }),

  // 2. PersonalTask
  object('PersonalTask', '个人待办', '个人生活待办任务（经 Foundry Action + Effect 与飞书任务双向同步）', {
    status: prop('任务状态', personalTaskStatus, true, statusMeta('task', true)),
    dueAt: prop('截止时间', timestamp, false, dateMeta('task', true)),
    notes: prop('任务详情', longText, false, { renderHints: { group: 'task' } }),
    externalTaskId: prop('飞书任务 GUID', id, false, { renderHints: { group: 'external' } }),
    dedupeKey: prop('任务去重键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'personal', icon: 'check' },
  }),

  // 3. PersonalExternalDispatch
  object('PersonalExternalDispatch', '个人外部受控动作单', '个人侧飞书/GWS 外部动作分级治理审计单（Tier 1 本人自控日历/任务/草稿/自提醒自动执行；Tier 2 对外发信/外邀/共享须人工批准后经 action_effects 执行）', {
    connector: prop('外部连接器类型', externalConnector, true, statusMeta('external', true)),
    operation: prop('外部动作操作类型', externalOperation, true, statusMeta('external', true)),
    governanceTier: prop('治理分级', governanceTier, true, statusMeta('governance', true)),
    status: prop('执行状态', dispatchStatus, true, statusMeta('external', true)),
    targetSummary: prop('目标摘要', text, true, { renderHints: { prominent: true, group: 'external' } }),
    payloadJson: prop('结构化外部载荷 JSON', longText, true, { renderHints: { group: 'external' } }),
    externalResourceId: prop('外部返回资源 ID', id, false, { renderHints: { prominent: true, group: 'external' } }),
    approvalNote: prop('审批或驳回说明', text, false, { renderHints: { group: 'governance' } }),
    dispatchReceipt: prop('外部执行回执', longText, false, { renderHints: { group: 'external' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'personal', icon: 'send' },
  }),

  // 4. PersonalContact
  object('PersonalContact', '亲友与生活人脉', '私人关系图谱（家人、伴侣、好友、狗友、泰拳/露营同好、生活服务对接人），物理隔离于公司 CRM', {
    relationship: prop('关系类型', contactRelationship, true, statusMeta('social', true)),
    aliases: prop('昵称或别名', stringArray, false, { renderHints: { group: 'social' } }),
    wechatHandle: prop('微信标识或备注名', text, false, { renderHints: { group: 'social' } }),
    interactionSummary: prop('近期互动摘要', longText, false, { renderHints: { prominent: true, group: 'social' } }),
    preferences: prop('重要偏好或备忘', longText, false, { renderHints: { group: 'social' } }),
    lastContactedAt: prop('最近联系时间', timestamp, false, dateMeta('social', false)),
    notes: prop('备注说明', longText, false, { renderHints: { group: 'social' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'social', icon: 'user' },
  }),

  // 5. PersonalCircle
  object('PersonalCircle', '生活与兴趣圈子', '活跃生活社群与兴趣圈（泰拳、遛狗、露营、滑雪、潜水、社交聚会、投资研究等）', {
    category: prop('圈子分类', circleCategory, true, statusMeta('social', true)),
    channel: prop('所在平台渠道', sourceChannel, true, statusMeta('social', false)),
    chatRef: prop('群聊或会话标识', text, false, { renderHints: { group: 'social' } }),
    description: prop('圈子定位与活动摘要', longText, false, { renderHints: { prominent: true, group: 'social' } }),
    activeStatus: prop('活跃状态', circleStatus, true, statusMeta('social', true)),
    notes: prop('备注说明', longText, false, { renderHints: { group: 'social' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'social', icon: 'users' },
  }),

  // 6. Pet
  object('Pet', '宠物档案', '个人宠物档案与日常照护状态（狂犬疫苗、狗证、洗护、遛狗路线与提醒）', {
    species: prop('宠物种类', petSpecies, true, statusMeta('pet', true)),
    breed: prop('品种', text, false, { renderHints: { group: 'pet' } }),
    careStatus: prop('照护状态', petCareStatus, true, statusMeta('pet', true)),
    lastVaccineAt: prop('上次疫苗时间', timestamp, false, dateMeta('pet', false)),
    nextVaccineDueAt: prop('下次疫苗到期时间', timestamp, false, dateMeta('pet', true)),
    licenseNote: prop('狗证/证件说明', text, false, { renderHints: { group: 'pet' } }),
    routineNote: prop('遛狗路线与日常习惯', longText, false, { renderHints: { prominent: true, group: 'pet' } }),
    notes: prop('备注说明', longText, false, { renderHints: { group: 'pet' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'personal', icon: 'heart' },
  }),

  // 7. PersonalSubscription
  object('PersonalSubscription', '个人订阅台账', '个人软件、AI 模型、VPS、云存储与支付卡订阅状态机台账（承接 subs-ledger.json，驱动每日扣费失败与待取消提醒）', {
    serviceCategory: prop('服务类别', subscriptionCategory, true, statusMeta('finance', true)),
    status: prop('订阅治理状态', subscriptionStatus, true, statusMeta('finance', true)),
    amountText: prop('金额与币种描述', text, false, { renderHints: { prominent: true, group: 'finance' } }),
    billingCycle: prop('计费周期', text, false, { renderHints: { group: 'finance' } }),
    nextDueText: prop('下次到期日描述', text, false, { renderHints: { prominent: true, group: 'finance' } }),
    lastPaidNote: prop('最近成功付费记录', text, false, { renderHints: { group: 'finance' } }),
    paymentMethod: prop('支付方式', text, false, { renderHints: { group: 'finance' } }),
    priority: prop('处理优先级', priorityLevel, true, statusMeta('finance', true)),
    muted: prop('是否静音告警', bool, true, { renderHints: { group: 'finance' } }),
    mutePattern: prop('关联邮件静音正则', text, false, { renderHints: { group: 'finance' } }),
    why: prop('关注原因与背景', longText, false, { renderHints: { group: 'finance' } }),
    recommendedAction: prop('建议处理动作', longText, false, { renderHints: { prominent: true, group: 'finance' } }),
    evidenceNote: prop('账单/邮件依据摘要', longText, false, { renderHints: { group: 'finance' } }),
    notes: prop('备注说明', longText, false, { renderHints: { group: 'finance' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'finance', icon: 'credit-card' },
  }),

  // 8. PersonalPlace
  object('PersonalPlace', '收藏地点与场馆', '餐厅、酒吧、露营地、泰拳馆、遛狗公园与朋友推荐宝藏地清单', {
    placeKind: prop('地点类别', placeKind, true, statusMeta('place', true)),
    area: prop('所在区域/商圈', text, false, { renderHints: { prominent: true, group: 'place' } }),
    address: prop('具体地址或入口说明', text, false, { renderHints: { group: 'place' } }),
    visitStatus: prop('探访状态', placeVisitStatus, true, statusMeta('place', true)),
    notes: prop('推荐亮点或备忘', longText, false, { renderHints: { prominent: true, group: 'place' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'personal', icon: 'map-pin' },
  }),

  // 9. HomeAssetMaintenance
  object('HomeAssetMaintenance', '居家维保与设备', '房屋地暖/物业维保、小米智能家居与车辆日常保养事项', {
    assetKind: prop('居家资产类别', homeAssetKind, true, statusMeta('home', true)),
    status: prop('维保状态', homeMaintenanceStatus, true, statusMeta('home', true)),
    vendorName: prop('物业或服务方名称', text, false, { renderHints: { prominent: true, group: 'home' } }),
    scheduledAt: prop('预约上门时间', timestamp, false, dateMeta('home', true)),
    locationArea: prop('房间/位置', text, false, { renderHints: { group: 'home' } }),
    notes: prop('故障与处理详情', longText, false, { renderHints: { prominent: true, group: 'home' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'personal', icon: 'home' },
  }),

  // 10. PersonalHealthLog
  object('PersonalHealthLog', '健康理疗与训练', '正骨理疗、泰拳训练、体检与身体恢复记录', {
    healthKind: prop('健康记录类型', healthKind, true, statusMeta('health', true)),
    occurredAt: prop('发生或预约时间', timestamp, true, dateMeta('health', true)),
    status: prop('记录状态', healthLogStatus, true, statusMeta('health', true)),
    bodyFocus: prop('关注部位或训练主题', text, false, { renderHints: { prominent: true, group: 'health' } }),
    notes: prop('体验与注意事项', longText, false, { renderHints: { prominent: true, group: 'health' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'personal', icon: 'activity' },
  }),

  // 11. PersonalMediaItem
  object('PersonalMediaItem', '影音追剧清单', '个人夸克网盘影视资源与追剧台账（承接 quark-tracker shows.json 与 watchlist.md，状态机管理追踪/已入库/待选/完结）', {
    mediaKind: prop('内容类型', mediaKind, true, statusMeta('media', true)),
    watchStatus: prop('追踪与入库状态', mediaWatchStatus, true, statusMeta('media', true)),
    qualitySpec: prop('画质规格', text, false, { renderHints: { group: 'media' } }),
    quarkPath: prop('夸克网盘归档目录', text, false, { renderHints: { group: 'media' } }),
    candidateLink: prop('候选或持续复用夸克链接', text, false, { renderHints: { group: 'media' } }),
    missingEpisodesSummary: prop('缺集状态摘要', text, false, { renderHints: { prominent: true, group: 'media' } }),
    activeTracking: prop('是否启用自动追更', bool, true, { renderHints: { group: 'media' } }),
    notes: prop('追剧备注与源记录', longText, false, { renderHints: { group: 'media' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'media', icon: 'film' },
  }),

  // 12. PersonalFinanceNote
  object('PersonalFinanceNote', '个人财务与交易观察', '个人月度 AI 支出追踪、家庭收支提醒与个人币圈/交易观察笔记（独立于公司账本）', {
    financeKind: prop('财务观察类别', financeKind, true, statusMeta('finance', true)),
    occurredAt: prop('记录时间', timestamp, true, dateMeta('finance', true)),
    amountText: prop('涉及金额描述', text, false, { renderHints: { prominent: true, group: 'finance' } }),
    currency: prop('币种', text, false, { renderHints: { group: 'finance' } }),
    sentimentOrAction: prop('结论或后续动作', text, false, { renderHints: { prominent: true, group: 'finance' } }),
    notes: prop('观察详情', longText, false, { renderHints: { group: 'finance' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'finance', icon: 'dollar-sign' },
  }),
];

export const businessObjectTypeNames = objects.map(o => o.apiName);

export const typeGroups = [
  {
    apiName: 'PersonalDailyWorkspace',
    displayName: '日程、待办与外部动作',
    description: '个人行程、待办任务及受控飞书/GWS 外部动作执行单',
    objectTypes: ['PersonalScheduleEvent', 'PersonalTask', 'PersonalExternalDispatch'],
  },
  {
    apiName: 'PersonalSocialAndLife',
    displayName: '亲友、圈子、宠物、地点、居家与健康',
    description: '个人人脉关系、兴趣社群、宠物照护、收藏地点、居家维保与健康训练档案',
    objectTypes: ['PersonalContact', 'PersonalCircle', 'Pet', 'PersonalPlace', 'HomeAssetMaintenance', 'PersonalHealthLog'],
  },
  {
    apiName: 'PersonalFinanceAndMedia',
    displayName: '订阅台账、财务观察与影音追剧',
    description: '个人订阅扣费治理、AI 开销/交易观察与夸克追剧观影清单',
    objectTypes: ['PersonalSubscription', 'PersonalFinanceNote', 'PersonalMediaItem'],
  },
];

const link = (apiName, description, fromType, fromName, fromCard, toType, toName, toCard) => ({
  apiName,
  description,
  from: { type: fromType, name: fromName, cardinality: fromCard },
  to: { type: toType, name: toName, cardinality: toCard },
  typeClasses: [{ kind: 'domain', name: 'personal' }],
  renderHints: { prominent: true, category: 'personal' },
});

const links = [
  link('PersonalDispatchSchedule', '个人外部动作单关联私人行程', 'PersonalExternalDispatch', 'scheduleEvent', 'one', 'PersonalScheduleEvent', 'externalDispatches', 'many'),
  link('PersonalDispatchTask', '个人外部动作单关联个人待办', 'PersonalExternalDispatch', 'personalTask', 'one', 'PersonalTask', 'externalDispatches', 'many'),
  link('PersonalContactCircle', '亲友归属兴趣圈子', 'PersonalContact', 'circles', 'many', 'PersonalCircle', 'members', 'many'),
  link('PersonalPlaceRecommender', '收藏地点推荐人', 'PersonalPlace', 'recommendedBy', 'one', 'PersonalContact', 'recommendedPlaces', 'many'),
  link('PersonalScheduleContact', '私人行程同行或对接人', 'PersonalScheduleEvent', 'companion', 'one', 'PersonalContact', 'scheduleEvents', 'many'),
  link('PersonalSchedulePlace', '私人行程关联地点', 'PersonalScheduleEvent', 'place', 'one', 'PersonalPlace', 'scheduleEvents', 'many'),
  link('PersonalSchedulePet', '私人行程关联宠物', 'PersonalScheduleEvent', 'pet', 'one', 'Pet', 'scheduleEvents', 'many'),
  link('PersonalScheduleCircle', '私人行程关联圈子', 'PersonalScheduleEvent', 'circle', 'one', 'PersonalCircle', 'scheduleEvents', 'many'),
  link('PersonalTaskContact', '个人待办关联人脉', 'PersonalTask', 'contact', 'one', 'PersonalContact', 'tasks', 'many'),
  link('PersonalTaskPet', '个人待办关联宠物', 'PersonalTask', 'pet', 'one', 'Pet', 'tasks', 'many'),
  link('PersonalTaskSubscription', '个人待办关联订阅', 'PersonalTask', 'subscription', 'one', 'PersonalSubscription', 'tasks', 'many'),
  link('HomeMaintenanceContact', '居家维保对接人', 'HomeAssetMaintenance', 'contact', 'one', 'PersonalContact', 'homeMaintenances', 'many'),
  link('PersonalHealthContact', '健康理疗同行或对接人', 'PersonalHealthLog', 'companion', 'one', 'PersonalContact', 'healthLogs', 'many'),
  link('PersonalHealthPlace', '健康理疗或训练场馆', 'PersonalHealthLog', 'place', 'one', 'PersonalPlace', 'healthLogs', 'many'),
  link('PersonalFinanceContact', '个人财务观察关联亲友', 'PersonalFinanceNote', 'contact', 'one', 'PersonalContact', 'financeNotes', 'many'),
  link('PersonalFinanceSubscription', '个人财务观察关联订阅', 'PersonalFinanceNote', 'subscription', 'one', 'PersonalSubscription', 'financeNotes', 'many'),
];

export const businessLinkTypeNames = links.map(l => l.apiName);

const operations = [
  ['RecordPersonalSchedule', '幂等登记或改期私人行程（严格拒绝 [公司] 行程进入个人本体）', {
    dedupeKey: key,
    name: text,
    eventKind: personalScheduleKind,
    startAt: timestamp,
    endAt: timestamp,
    location: text,
    notes: longText,
    sourceChannel,
    status: choices('tentative', 'confirmed', 'synced', 'cancelled'),
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState,
    companion: ref('PersonalContact'),
    place: ref('PersonalPlace'),
    pet: ref('Pet'),
    circle: ref('PersonalCircle'),
  }, ['endAt', 'location', 'notes', 'status', 'externalCalendarProvider', 'externalCalendarEventId', 'calendarSyncState', 'companion', 'place', 'pet', 'circle'], {}],

  ['MarkPersonalScheduleSynced', '回写私人行程同步到外部日历的 event_id', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState: choices('synced', 'skipped', 'failed', 'cancelled'),
  }, ['externalCalendarEventId', 'calendarSyncState'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['UpdatePersonalScheduleStatus', '按合法状态机更新私人行程状态（含取消/完成）', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    status: personalScheduleStatus,
    notes: longText,
  }, ['notes'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['RecordPersonalTask', '登记个人待办任务', {
    dedupeKey: key,
    name: text,
    dueAt: timestamp,
    notes: longText,
    externalTaskId: id,
    contact: ref('PersonalContact'),
    pet: ref('Pet'),
    subscription: ref('PersonalSubscription'),
  }, ['dueAt', 'notes', 'externalTaskId', 'contact', 'pet', 'subscription'], {}],

  ['UpdatePersonalTaskStatus', '更新个人待办状态', {
    personalTask: ref('PersonalTask'),
    expectedRevision: revision,
    status: personalTaskStatus,
    externalTaskId: id,
    notes: longText,
  }, ['externalTaskId', 'notes'], { personalTask: 'PersonalTask' }],

  ['RequestPersonalSelfAction', '个人 Tier 1 低风险外部写操作直通车（本人日历/任务/草稿/本人自提醒 self_notify）', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['StagePersonalExternalDispatch', '个人 Tier 2 高风险对外动作暂存待人工审批', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['ApprovePersonalExternalDispatch', '批准个人 Tier 2 外部动作单', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, ['approvalNote'], { dispatch: 'PersonalExternalDispatch' }],

  ['RejectPersonalExternalDispatch', '驳回个人 Tier 2 外部动作单', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['ExecuteApprovedPersonalDispatch', '将已批准个人外部动作单写入事务性 action_effects Outbox', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['RecordPersonalDispatchReceipt', '回写个人外部动作单执行凭据并自动对账关联日程/任务', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    status: choices('dispatched', 'failed'),
    externalResourceId: id,
    dispatchReceipt: longText,
  }, ['externalResourceId', 'dispatchReceipt'], { dispatch: 'PersonalExternalDispatch' }],

  ['UpsertPersonalContact', '建档或更新亲友与生活人脉', {
    dedupeKey: key,
    name: text,
    relationship: contactRelationship,
    aliases: stringArray,
    wechatHandle: text,
    interactionSummary: longText,
    preferences: longText,
    lastContactedAt: timestamp,
    notes: longText,
    sourceChannel,
    circles: { type: 'array', items: ref('PersonalCircle'), maxItems: 20 },
  }, ['aliases', 'wechatHandle', 'interactionSummary', 'preferences', 'lastContactedAt', 'notes', 'circles'], {}],

  ['UpsertPersonalCircle', '建档或更新生活与兴趣社群圈子', {
    dedupeKey: key,
    name: text,
    category: circleCategory,
    channel: sourceChannel,
    chatRef: text,
    description: longText,
    activeStatus: circleStatus,
    notes: longText,
  }, ['chatRef', 'description', 'activeStatus', 'notes'], {}],

  ['UpsertPet', '建档或更新宠物档案与照护状态', {
    dedupeKey: key,
    name: text,
    species: petSpecies,
    breed: text,
    careStatus: petCareStatus,
    lastVaccineAt: timestamp,
    nextVaccineDueAt: timestamp,
    licenseNote: text,
    routineNote: longText,
    notes: longText,
  }, ['breed', 'careStatus', 'lastVaccineAt', 'nextVaccineDueAt', 'licenseNote', 'routineNote', 'notes'], {}],

  ['UpsertPersonalSubscription', '建档或更新个人订阅台账', {
    dedupeKey: key,
    name: text,
    serviceCategory: subscriptionCategory,
    status: subscriptionStatus,
    amountText: text,
    billingCycle: text,
    nextDueText: text,
    lastPaidNote: text,
    paymentMethod: text,
    priority: priorityLevel,
    muted: bool,
    mutePattern: text,
    why: longText,
    recommendedAction: longText,
    evidenceNote: longText,
    notes: longText,
  }, ['amountText', 'billingCycle', 'nextDueText', 'lastPaidNote', 'paymentMethod', 'priority', 'muted', 'mutePattern', 'why', 'recommendedAction', 'evidenceNote', 'notes'], {}],

  ['UpdatePersonalSubscriptionStatus', '推进个人订阅状态机（待取消/扣费失败/正常/已取消）', {
    subscription: ref('PersonalSubscription'),
    expectedRevision: revision,
    status: subscriptionStatus,
    muted: bool,
    recommendedAction: longText,
    notes: longText,
  }, ['muted', 'recommendedAction', 'notes'], { subscription: 'PersonalSubscription' }],

  ['UpsertPersonalPlace', '建档或更新收藏地点、餐厅、露营地与场馆', {
    dedupeKey: key,
    name: text,
    placeKind,
    area: text,
    address: text,
    visitStatus: placeVisitStatus,
    notes: longText,
    sourceChannel,
    recommendedBy: ref('PersonalContact'),
  }, ['area', 'address', 'visitStatus', 'notes', 'recommendedBy'], {}],

  ['UpsertHomeAssetMaintenance', '建档或更新居家/物业维保与智能家居事项', {
    dedupeKey: key,
    name: text,
    assetKind: homeAssetKind,
    status: homeMaintenanceStatus,
    vendorName: text,
    scheduledAt: timestamp,
    locationArea: text,
    notes: longText,
    sourceChannel,
    contact: ref('PersonalContact'),
  }, ['vendorName', 'scheduledAt', 'locationArea', 'notes', 'contact'], {}],

  ['RecordPersonalHealthLog', '记录健康理疗、正骨、体检与泰拳训练', {
    dedupeKey: key,
    name: text,
    healthKind,
    occurredAt: timestamp,
    status: healthLogStatus,
    bodyFocus: text,
    notes: longText,
    sourceChannel,
    companion: ref('PersonalContact'),
    place: ref('PersonalPlace'),
  }, ['status', 'bodyFocus', 'notes', 'companion', 'place'], {}],

  ['UpsertPersonalMediaItem', '建档或更新个人影音追剧与观影清单', {
    dedupeKey: key,
    name: text,
    mediaKind,
    watchStatus: mediaWatchStatus,
    qualitySpec: text,
    quarkPath: text,
    candidateLink: text,
    missingEpisodesSummary: text,
    activeTracking: bool,
    notes: longText,
  }, ['qualitySpec', 'quarkPath', 'candidateLink', 'missingEpisodesSummary', 'activeTracking', 'notes'], {}],

  ['UpdatePersonalMediaStatus', '推进影音追踪与入库状态机', {
    mediaItem: ref('PersonalMediaItem'),
    expectedRevision: revision,
    watchStatus: mediaWatchStatus,
    qualitySpec: text,
    quarkPath: text,
    missingEpisodesSummary: text,
    activeTracking: bool,
    notes: longText,
  }, ['qualitySpec', 'quarkPath', 'missingEpisodesSummary', 'activeTracking', 'notes'], { mediaItem: 'PersonalMediaItem' }],

  ['RecordPersonalFinanceNote', '记录个人财务、月度 AI 开销或交易观察', {
    dedupeKey: key,
    name: text,
    financeKind,
    occurredAt: timestamp,
    amountText: text,
    currency: text,
    sentimentOrAction: text,
    notes: longText,
    sourceChannel,
    contact: ref('PersonalContact'),
    subscription: ref('PersonalSubscription'),
  }, ['amountText', 'currency', 'sentimentOrAction', 'notes', 'contact', 'subscription'], {}],
];

const guards = {
  UpdatePersonalScheduleStatus: {
    apiName: 'CanUpdatePersonalScheduleStatus',
    description: '校验私人行程状态跃迁合法性',
    parameters: record({ scheduleEvent: ref('PersonalScheduleEvent'), status: personalScheduleStatus }),
    message: '私人行程状态跃迁不合法或已处于终态',
  },
  ApprovePersonalExternalDispatch: {
    apiName: 'CanApprovePersonalExternalDispatch',
    description: '校验个人外部动作单处于 pending_approval 状态',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '仅 pending_approval 状态的个人外部动作单可批准',
  },
  RejectPersonalExternalDispatch: {
    apiName: 'CanRejectPersonalExternalDispatch',
    description: '校验个人外部动作单可驳回',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '仅 draft 或 pending_approval 状态的个人外部动作单可驳回',
  },
  ExecuteApprovedPersonalDispatch: {
    apiName: 'CanExecuteApprovedPersonalDispatch',
    description: '校验个人外部动作单已处于 approved 状态',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '仅 approved 状态的个人外部动作单允许执行',
  },
  UpdatePersonalSubscriptionStatus: {
    apiName: 'CanUpdatePersonalSubscriptionStatus',
    description: '校验个人订阅状态跃迁合法性',
    parameters: record({ subscription: ref('PersonalSubscription'), status: subscriptionStatus }),
    message: '个人订阅状态跃迁不合法或已处于终态',
  },
  UpdatePersonalMediaStatus: {
    apiName: 'CanUpdatePersonalMediaStatus',
    description: '校验影音追踪状态跃迁合法性',
    parameters: record({ mediaItem: ref('PersonalMediaItem'), watchStatus: mediaWatchStatus }),
    message: '影音追踪状态跃迁不合法或已处于终态',
  },
};

const readQueries = [
  {
    apiName: 'ListPersonalSchedules',
    description: '查询个人私人行程清单',
    parameters: record({ status: personalScheduleStatus, includeCancelled: bool }, ['status', 'includeCancelled']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: record({
          id,
          ref: ref('PersonalScheduleEvent'),
          name: text,
          eventKind: personalScheduleKind,
          status: personalScheduleStatus,
          startAt: timestamp,
          endAt: nullableText,
          location: nullableText,
          notes: nullableText,
          sourceChannel,
          externalCalendarProvider: nullableText,
          externalCalendarEventId: nullableText,
          calendarSyncState,
          dedupeKey: key,
          revision,
        }),
      },
    }),
  },
  {
    apiName: 'ListPersonalTasks',
    description: '查询个人待办任务清单',
    parameters: record({ status: personalTaskStatus }, ['status']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: record({
          id,
          ref: ref('PersonalTask'),
          name: text,
          status: personalTaskStatus,
          dueAt: nullableText,
          notes: nullableText,
          externalTaskId: nullableText,
          dedupeKey: key,
          revision,
        }),
      },
    }),
  },
  {
    apiName: 'ListPersonalExternalDispatches',
    description: '查询个人外部动作单清单',
    parameters: record({ connector: externalConnector, governanceTier, status: dispatchStatus }, ['connector', 'governanceTier', 'status']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      pendingApprovalCount: { type: 'integer', minimum: 0 },
      queuedCount: { type: 'integer', minimum: 0 },
      dispatchedCount: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: record({
          id,
          ref: ref('PersonalExternalDispatch'),
          name: text,
          connector: externalConnector,
          operation: externalOperation,
          governanceTier,
          status: dispatchStatus,
          targetSummary: text,
          payloadJson: longText,
          externalResourceId: nullableText,
          approvalNote: nullableText,
          dispatchReceipt: nullableText,
          dedupeKey: key,
          scheduleEventId: nullableText,
          scheduleEventRef: nullableRef('PersonalScheduleEvent'),
          personalTaskId: nullableText,
          personalTaskRef: nullableRef('PersonalTask'),
          recordedAt: nullableText,
          updatedAt: nullableText,
          revision,
        }),
      },
    }),
  },
  {
    apiName: 'ListPersonalSubscriptions',
    description: '查询个人订阅台账与待处理告警',
    parameters: record({ status: subscriptionStatus, includeMuted: bool }, ['status', 'includeMuted']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      cancelPendingCount: { type: 'integer', minimum: 0 },
      paymentFailedCount: { type: 'integer', minimum: 0 },
      watchCount: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: record({
          id,
          ref: ref('PersonalSubscription'),
          name: text,
          serviceCategory: subscriptionCategory,
          status: subscriptionStatus,
          amountText: nullableText,
          billingCycle: nullableText,
          nextDueText: nullableText,
          lastPaidNote: nullableText,
          paymentMethod: nullableText,
          priority: priorityLevel,
          muted: bool,
          mutePattern: nullableText,
          why: nullableText,
          recommendedAction: nullableText,
          evidenceNote: nullableText,
          dedupeKey: key,
          revision,
        }),
      },
    }),
  },
  {
    apiName: 'ListPersonalMediaItems',
    description: '查询个人影音追剧与观影清单',
    parameters: record({ mediaKind, watchStatus: mediaWatchStatus, activeTrackingOnly: bool }, ['mediaKind', 'watchStatus', 'activeTrackingOnly']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      activeTrackingCount: { type: 'integer', minimum: 0 },
      inQuarkCount: { type: 'integer', minimum: 0 },
      wantedCount: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: record({
          id,
          ref: ref('PersonalMediaItem'),
          name: text,
          mediaKind,
          watchStatus: mediaWatchStatus,
          qualitySpec: nullableText,
          quarkPath: nullableText,
          candidateLink: nullableText,
          missingEpisodesSummary: nullableText,
          activeTracking: bool,
          notes: nullableText,
          dedupeKey: key,
          revision,
        }),
      },
    }),
  },
  {
    apiName: 'GetPersonalLifeOverview',
    description: '读取独立个人本体 PersonalLife 全景摘要（12 类生活对象计数与活跃关键项）',
    parameters: record({}, []),
    returns: record({
      counts: record({
        schedules: { type: 'integer', minimum: 0 },
        tasks: { type: 'integer', minimum: 0 },
        dispatches: { type: 'integer', minimum: 0 },
        contacts: { type: 'integer', minimum: 0 },
        circles: { type: 'integer', minimum: 0 },
        pets: { type: 'integer', minimum: 0 },
        subscriptions: { type: 'integer', minimum: 0 },
        places: { type: 'integer', minimum: 0 },
        homeMaintenance: { type: 'integer', minimum: 0 },
        healthLogs: { type: 'integer', minimum: 0 },
        mediaItems: { type: 'integer', minimum: 0 },
        financeNotes: { type: 'integer', minimum: 0 },
      }),
      activeSubscriptionsNeedingAttention: { type: 'integer', minimum: 0 },
      openHomeMaintenanceCount: { type: 'integer', minimum: 0 },
      activeMediaTrackingCount: { type: 'integer', minimum: 0 },
      pendingApprovalDispatches: { type: 'integer', minimum: 0 },
    }),
  },
];

// Machinery Process Specifications (5 Processes)
const simpleMetrics = (nodeLabel, edgeLabel, unit = '项') => ({
  node: {
    label: nodeLabel,
    aggregation: { op: 'count' },
    decimals: 0,
    unit,
    colors: [{ min: 0, color: 'green' }, { min: 10, color: 'amber' }, { min: 30, color: 'red' }],
  },
  edge: {
    label: edgeLabel,
    aggregation: { op: 'count' },
    decimals: 0,
    unit: '次',
    colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
  },
});

export const personalScheduleMachinery = {
  states: personalScheduleStatus.enum.map(name => ({
    name,
    ...(PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 86400 }),
  })),
  transitions: [
    { from: null, to: 'tentative', action: 'RecordPersonalSchedule' },
    { from: null, to: 'confirmed', action: 'RecordPersonalSchedule' },
    { from: null, to: 'synced', action: 'RecordPersonalSchedule' },
    { from: null, to: 'cancelled', action: 'RecordPersonalSchedule' },
    { from: 'tentative', to: 'confirmed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'tentative', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'tentative', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'synced', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'synced', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  ],
  metrics: simpleMetrics('私人行程数量', '私人行程流转', '场'),
};

export const personalTaskMachinery = {
  states: personalTaskStatus.enum.map(name => ({
    name,
    ...(PERSONAL_TASK_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 259200 }),
  })),
  transitions: [
    { from: null, to: 'open', action: 'RecordPersonalTask' },
    { from: 'open', to: 'in_progress', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
  ],
  metrics: simpleMetrics('个人待办数量', '待办状态流转'),
};

export const personalDispatchMachinery = {
  states: dispatchStatus.enum.map(name => ({
    name,
    ...(PERSONAL_DISPATCH_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: name === 'pending_approval' ? 86400 : 1800 }),
  })),
  transitions: [
    { from: null, to: 'queued', action: 'RequestPersonalSelfAction' },
    { from: null, to: 'pending_approval', action: 'StagePersonalExternalDispatch' },
    { from: 'pending_approval', to: 'approved', action: 'ApprovePersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'pending_approval', to: 'rejected', action: 'RejectPersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'draft', to: 'rejected', action: 'RejectPersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'approved', to: 'queued', action: 'ExecuteApprovedPersonalDispatch', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'dispatched', action: 'RecordPersonalDispatchReceipt', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'failed', action: 'RecordPersonalDispatchReceipt', execution: { subject: 'dispatch' } },
  ],
  metrics: simpleMetrics('个人外部动作数', '外部动作流转', '次'),
};

export const personalSubscriptionMachinery = {
  states: subscriptionStatus.enum.map(name => ({
    name,
    ...(PERSONAL_SUBSCRIPTION_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: name === 'payment_failed' ? 43200 : 604800 }),
  })),
  transitions: [
    ...subscriptionStatus.enum.map(to => ({ from: null, to, action: 'UpsertPersonalSubscription' })),
    ...[...PERSONAL_SUBSCRIPTION_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({
        from,
        to,
        action: 'UpdatePersonalSubscriptionStatus',
        execution: { subject: 'subscription' },
      })),
    ),
  ],
  metrics: simpleMetrics('个人订阅项数', '订阅治理流转'),
};

export const personalMediaMachinery = {
  states: mediaWatchStatus.enum.map(name => ({
    name,
    ...(PERSONAL_MEDIA_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 604800 }),
  })),
  transitions: [
    ...mediaWatchStatus.enum.map(to => ({ from: null, to, action: 'UpsertPersonalMediaItem' })),
    ...[...PERSONAL_MEDIA_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({
        from,
        to,
        action: 'UpdatePersonalMediaStatus',
        execution: { subject: 'mediaItem' },
      })),
    ),
  ],
  metrics: simpleMetrics('影音清单项数', '影音状态流转', '部'),
};

export const scenarioMergeAction = {
  apiName: 'MergeScenarioProposal',
  description: '将已审阅批准的个人 Scenario 提案原子合并至 PersonalLife 实时账本',
  typeClasses: [
    { kind: 'domain', name: 'personal' },
    { kind: 'action-kind', name: 'scenario-merge' },
  ],
  renderHints: { prominent: true, category: 'personal', confirmRequired: true },
  parameters: record({
    scenarioId: { type: 'string', format: 'uuid' },
    expectedRevision: revision,
  }),
  objectParameters: {},
  submissionCriteria: [],
  rules: [{
    op: 'applyScenario',
    scenario: { parameter: 'scenarioId' },
    expectedRevision: { parameter: 'expectedRevision' },
    objectTypes: businessObjectTypeNames,
    linkTypes: businessLinkTypeNames,
  }],
  result: { type: 'OntologyScenario', id: { parameter: 'scenarioId' } },
};

export const ontology = {
  id: 'PersonalLife',
  version: '0.2.0',
  sharedProperties,
  typeGroups,
  objectTypes: objects,
  interfaceTypes,
  linkTypes: links,
  dataSources: [],
  functionTypes: [
    ...operations.map(([apiName, description, fields, optional = []]) => ({
      apiName,
      description,
      parameters: record(fields, optional),
      returns: ref(),
      edits: true,
      typeClasses: [{ kind: 'function-kind', name: 'action-mutation' }],
      renderHints: { category: 'mutation' },
    })),
    ...Object.values(guards).map(({ apiName, description, parameters }) => ({
      apiName,
      description,
      parameters,
      returns: bool,
      edits: false,
      typeClasses: [{ kind: 'function-kind', name: 'submission-guard' }],
      renderHints: { category: 'guard' },
    })),
    ...readQueries.map(fn => ({
      ...fn,
      edits: false,
      typeClasses: [{ kind: 'function-kind', name: 'read-query' }],
      renderHints: { prominent: true, category: 'query' },
    })),
  ],
  actionTypes: operations.map(([apiName, description, fields, optional = [], objectParameters = {}]) => {
    const guard = guards[apiName];
    return {
      apiName,
      description,
      parameters: record(fields, optional),
      objectParameters,
      submissionCriteria: guard
        ? [{
            function: guard.apiName,
            arguments: Object.fromEntries(
              Object.keys(guard.parameters.properties).map(name => [name, { parameter: name }]),
            ),
            message: guard.message,
          }]
        : [],
      function: apiName,
      typeClasses: [{ kind: 'domain', name: 'personal' }],
      renderHints: { prominent: true, category: 'personal' },
    };
  }),
};
