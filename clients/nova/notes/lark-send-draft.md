# 飞书发送记录

## 收件人

马渭刚  
飞书 open_id：`ou_325e56a15ea97dc26facd52608205d58`  
P2P chat_id：`oc_77e9941a2a6f3bc224e5b77e004498cd`

## 发送状态

已发送。  
发送时间：`2026-05-20 10:18 CST`  
发送方式：先用飞书 CLI 上传 PDF 到云空间并设置外部链接可读，再通过飞书客户端发送链接版消息。  
飞书消息 ID：`om_x100b6fe5ee1ac8ecc3c3732a24502e3`

## 飞书文件

本地 PDF：

`/Users/proerror/Documents/Forge/clients/nova/contracts/pdf/01-SOW-001A-phase1-training-sdd-tdd-pilot-zh.pdf`

飞书客户文件夹：

`https://mandonothing.feishu.cn/drive/folder/BTuxfSIuRlwwjQd8gUac20HMn4e`

飞书 PDF 文件：

`https://www.feishu.cn/file/HcYGbWonWoIiigx11v9cvPhYnDc`

权限设置：`external_access=true`，`link_share_entity=anyone_readable`，`security_entity=anyone_can_view`，`share_entity=only_full_access`。

## 已发送文字

马总您好，

我这边先把第一阶段 SOW 草案的飞书文件链接发您确认一下：
https://www.feishu.cn/file/HcYGbWonWoIiigx11v9cvPhYnDc

这个版本对应 Operation Forge 第一阶段导入与 SDD/TDD AI 工程 Pilot，周期为三个月，范围包括培训、真实 Pilot、SDD/TDD 工作流落地、Review Pipeline、AI Coding Governance v1 和阶段性交付验收。

也请您重点帮忙确认几件事：

1. SOW 的项目范围、交付物和验收方式是否符合我们前面沟通的预期；
2. 项目费用是否按 90 天固定 package commitment 处理，总额 USD 45,000；付款节点为：签署 / 项目启动前 USD 5,000，kickoff 前或 Day 15 前 USD 10,000，Day 45 前 USD 15,000，Day 75 前 USD 15,000；
3. Claude、Codex 或类似 AI coding / agent 工具的账号、seat、API token、模型额度和 token / credit 消耗由贵方提供或承担，这个边界是否 OK；
4. 该 package 一旦签署即不可撤销；如贵方中途要求提前结束、暂停、取消或不继续使用服务，项目总费用中尚未支付的余额仍需结清；这个边界是否 OK；
5. 正式签署主体请您再确认一下，可能是上海主体、中国其他主体或 offshore entity 都可以，我们会按贵方最终确认的信息更新合同抬头、注册地址、注册号和签署人信息。

您看完后，如果 SOW 范围没有问题，我再把 MSA、商业条款页和 AI 工具账号责任附件一并整理成正式签约包。

谢谢。

## CLI 发送限制记录

直接用飞书 CLI 向该外部联系人 P2P 发送消息被飞书开放 API 拒绝：

- `--as bot --user-id ...` 返回 `Bot has NO availability to this user`
- `--as user --user-id ...` 返回 `cross tenant p2p chat operate forbid`
- `--as user --chat-id ...` 返回 `Permission denied [230027]`

因此本次实际发送采用客户端发送链接的方式，并用 CLI 读取最近消息确认已发出。
