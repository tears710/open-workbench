const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRelState, parseRelDetail, parseApproach, bucketOf, normTrack, normProvince, normalize, sortLeads, text,
  levelRank, topLevel, strongCount, bestLines
} = require('../../tools/sync/aitable_leads_sync');

test('parseRelState 认销售关联状态，缺失时按证据串兜底', () => {
  assert.equal(parseRelState('可以关联', ''), 'open');
  assert.equal(parseRelState('不可以关联', ''), 'blocked');
  assert.equal(parseRelState('待核验', ''), 'verify');
  assert.equal(parseRelState('', '未关联〔可以关联·2026-10-29 复核〕：三查 0 命中'), 'open');
  assert.equal(parseRelState('', '已被销售占用〔命中〕：张三(国内直销)'), 'blocked');
  assert.equal(parseRelState('', ''), 'unknown');
});

test('parseRelDetail 判定关联种类并抽出归属人 / 团队 / CID / 证据时点', () => {
  const own = parseRelDetail('本团队已跟〔命中〕：孙田杰(挖掘)、刘英男(挖掘)、孙田杰(Maas电销)；团队 新势力+/大连战区；百胜团东区/AI Spark');
  assert.equal(own.relKind, 'own');
  /* 同名多类别合并成一条，不重复列人 */
  assert.deepEqual(own.owners, [{ n: '孙田杰', c: '挖掘/Maas电销', alias: '' }, { n: '刘英男', c: '挖掘', alias: '' }]);
  assert.equal(own.ownerTeam, '新势力+/大连战区 / 百胜团东区/AI Spark');
  assert.equal(own.cid, '');

  const taken = parseRelDetail('已被销售占用〔命中·2026-10-29 复核〕：示例智能科技股份有限公司 ECID 160288003；归属 张粟舟(国内直销，花名锦卫)；团队 Maaster/互联网三部；CID 160288003');
  assert.equal(taken.relKind, 'taken');
  assert.deepEqual(taken.owners, [{ n: '张粟舟', c: '国内直销', alias: '锦卫' }]);
  assert.equal(taken.evidenceAt, '2026-10-29');
  /* ECID 尾巴不能当 CID */
  assert.equal(parseRelDetail('已被销售占用〔命中〕：某公司；ECID 177709209').cid, '');
  assert.equal(parseRelDetail('已被销售占用〔命中〕：某公司；ECID 177709209；CID 102817940').cid, '102817940');

  /* 花名在前、类别在括号外的截图核验写法 */
  const shot = parseRelDetail('已被销售占用〔截图核验 2026-10-28〕：刘海鹏(海枫) 国内直销；团队 新东区/DELTA团队');
  assert.deepEqual(shot.owners, [{ n: '刘海鹏', c: '国内直销', alias: '海枫' }]);
  assert.equal(shot.evidenceAt, '2026-10-28');

  /* 归属人不可见时不硬凑人名 */
  const hidden = parseRelDetail('已被销售占用〔命中〕：其他团队（归属人不可见）；团队 政企事业部/MaaS业务部');
  assert.deepEqual(hidden.owners, []);
  assert.equal(hidden.ownerHidden, true);

  assert.equal(parseRelDetail('未关联〔可以关联·2026-10-29 复核〕：全站检索 0 命中。证据时点 2026-10-29 18:41。').relKind, 'free');
  assert.equal(parseRelDetail('未关联〔可以关联·2026-10-29 复核〕：全站检索 0 命中。证据时点 2026-10-29 18:41。').evidenceAt, '2026-10-29 18:41');
  assert.equal(parseRelDetail('重复线索〔合并·2026-10-29 复核〕：与阶跃星辰同一主体').relKind, 'dup');
  assert.equal(parseRelDetail('不可关联〔2026-10-29 复核〕：无工商主体可检索，属无效线索').relKind, 'invalid');
  assert.equal(parseRelDetail('〔用户确认 2026-10-28〕新石器已是KA客户，不重复关联').relKind, 'ka');
  assert.equal(parseRelDetail('已被伙伴客户 某司 认领（分销&总代）').relKind, 'partner');
});

test('parseRelDetail 识别区域外不交付 BTE', () => {
  assert.equal(parseRelDetail('〔区域外·不交付 BTE：省份 广东 不在白名单〕已被销售占用〔命中〕：尹元朝(国内直销)').outOfRegion, true);
  assert.equal(parseRelDetail('已被销售占用〔命中〕：尹元朝(国内直销)').outOfRegion, false);
});

test('parseApproach 按建联方式建议前缀分流', () => {
  assert.equal(parseApproach('内部协同：CRM 已由 陈思 认领，不重复触达'), 'coop');
  assert.equal(parseApproach('冷建联：官网 spark-x.cc + 北京本地渠道'), 'cold');
  assert.equal(parseApproach('待核验（暂不触达，待人工核实主体）'), 'verify');
  assert.equal(parseApproach('不触达：本轮不动'), 'hold');
  assert.equal(parseApproach('换个说法'), 'other');
  assert.equal(parseApproach(''), 'unknown');
});

test('bucketOf 把可动性与关联种类合成档位', () => {
  assert.equal(bucketOf({ rel: 'open', outOfRegion: false, relKind: 'free' }), 'open');
  assert.equal(bucketOf({ rel: 'open', outOfRegion: true, relKind: 'free' }), 'openOut');
  assert.equal(bucketOf({ rel: 'verify', outOfRegion: false, relKind: 'unknown' }), 'verify');
  assert.equal(bucketOf({ rel: 'blocked', outOfRegion: false, relKind: 'own' }), 'own');
  assert.equal(bucketOf({ rel: 'blocked', outOfRegion: false, relKind: 'taken' }), 'taken');
  assert.equal(bucketOf({ rel: 'blocked', outOfRegion: false, relKind: 'invalid' }), 'other');
});

test('等级口径：高>中高>中>低中>低>不适用，空值不入档', () => {
  assert.equal(levelRank('高'), 5);
  assert.equal(levelRank('中高'), 4);
  assert.equal(levelRank('低中'), 2);
  assert.equal(levelRank('不适用'), 0);
  assert.equal(levelRank(''), null);
  assert.equal(levelRank('没见过的档位'), null);
  const r = { maas: '高', qoder: '中高', qw: '不适用', agent: '' };
  assert.equal(topLevel(r), 5);
  assert.equal(strongCount(r), 2);
  assert.deepEqual(bestLines(r), ['MaaS']);
  assert.equal(topLevel({ maas: '', qoder: '', qw: '', agent: '' }), null);
});

test('normTrack 把自由文本赛道归入雷达方向', () => {
  assert.equal(normTrack('具身智能 / 人形机器人'), '具身智能/机器人');
  assert.equal(normTrack('音频AI / 大模型'), 'AI语音/音频');
  assert.equal(normTrack('AI制药 / AI4S / 生命科学'), 'AI4S/医药');
  assert.equal(normTrack('Agent/智能体'), 'Agent/智能体');
  assert.equal(normTrack(''), '其他');
});

test('normProvince 省份为空或「未披露」时按城市推断', () => {
  assert.equal(normProvince('', '北京市'), '北京');
  assert.equal(normProvince('', '杭州'), '浙江');
  assert.equal(normProvince('山东省', ''), '山东');
  assert.equal(normProvince('未披露', '绍兴'), '浙江');
  assert.equal(normProvince('未披露', '火星'), '');
});

test('normalize 按字段名映射、去占位符，联系人字段只落布尔', () => {
  const nameOf = {
    f1: '企业名称', f2: '销售关联状态', f3: '城市', f4: '电话', f5: '邮箱', f6: '赛道',
    f7: '关联详情', f8: '建联方式建议', f9: 'MaaS等级', f10: '官网', f11: '序号', f12: '优先级'
  };
  const o = normalize({
    f1: 'Naive AI', f2: { id: 'x', name: '可以关联' }, f3: '济南市', f4: '13800000000', f5: '待补充',
    f6: '大模型/基座', f7: '未关联〔可以关联·2026-10-29 复核〕：三查 0 命中', f8: '冷建联：官网 + 本地渠道',
    f9: { id: 'y', name: '高' }, f10: '待补充', f11: '9', f12: { id: 'z', name: '高' }
  }, nameOf, ['山东']);
  assert.equal(o.name, 'Naive AI');
  assert.equal(o.rel, 'open');
  assert.equal(o.relKind, 'free');
  assert.equal(o.bucket, 'open');
  assert.equal(o.approachKind, 'cold');
  assert.equal(o.province, '山东');
  assert.equal(o.isPriority, true);
  assert.equal(o.maas, '高');
  assert.equal(o.seq, 9);
  assert.equal(o.priority, '高');
  assert.equal(o.website, '', '占位符「待补充」清空');
  /* 隐私护栏：号码与邮箱本体不入快照，只留有无 */
  assert.equal(o.hasPhone, true);
  assert.equal(o.hasEmail, false);
  assert.equal(JSON.stringify(o).includes('13800000000'), false);
  assert.equal(text('token=abcdef'), '[已脱敏]');
});

test('normalize 白名单区域内不判区域外', () => {
  const nameOf = { f1: '企业名称', f2: '省份', f3: '关联详情' };
  const inList = normalize({ f1: '甲', f2: '北京', f3: '〔区域外·不交付 BTE〕已被销售占用〔命中〕：张三(国内直销)' }, nameOf, ['北京']);
  assert.equal(inList.outOfRegion, false);
  assert.equal(inList.bucket, 'taken');
  const outList = normalize({ f1: '乙', f2: '广东', f3: '〔区域外·不交付 BTE〕已被销售占用〔命中〕：李四(国内直销)' }, nameOf, ['北京']);
  assert.equal(outList.outOfRegion, true);
});

test('sortLeads 按档位 → 优先级 → 最高产品线等级 → 最新信号', () => {
  const rows = sortLeads([
    { name: '戊', bucket: 'taken', priority: '高', maas: '高', signalAt: '2026-10-20' },
    { name: '乙', bucket: 'open', priority: '中', maas: '中', signalAt: '2026-10-01' },
    { name: '丙', bucket: 'open', priority: '高', maas: '中', signalAt: '2026-10-01' },
    { name: '丁', bucket: 'open', priority: '高', maas: '高', signalAt: '2026-10-05' },
    { name: '甲', bucket: 'open', priority: '高', maas: '高', signalAt: '2026-10-09' },
    { name: '己', bucket: 'verify', priority: '高', maas: '高', signalAt: '2026-10-01' }
  ]);
  assert.deepEqual(rows.map(r => r.name), ['甲', '丁', '丙', '乙', '己', '戊']);
});
