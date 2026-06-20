# HR 合同与员工文件工作区

本目录用于放内部员工、顾问、外包人员相关文件。当前先保留工作区入口，具体人员文件不要直接放到模板目录。

## 模板来源

| 适用法 | 模板目录 |
|---|---|
| 中国大陆法律 | `../templates/legal/china/` |
| 新加坡法律 | `../templates/legal/singapore/` |

## 建议目录结构

```text
hr/
├── README.md
├── employees/
│   └── <person-slug>/
│       ├── employment-agreement-current.pdf
│       ├── handbook-acknowledgement.pdf
│       └── confidentiality-ip-data-addendum.pdf
├── contractors/
│   └── <person-or-vendor-slug>/
│       ├── contractor-services-agreement-current.pdf
│       └── confidentiality-ip-data-addendum.pdf
└── handbook/
    ├── china-employee-handbook-current.pdf
    └── singapore-employee-handbook-current.pdf
```

## 文件规则

- 员工个人资料、身份证件、薪资和绩效文件属于敏感资料，不建议直接进入普通 Git 仓库。
- 可提交空目录说明、模板副本和去敏版本；真实签署件应放加密存储或受控云盘。
- 员工手册、政策制度和空白合同模板可以版本化。
- 真实个人合同进入 Git 前，必须先确认是否需要脱敏。
