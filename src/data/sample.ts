import type { ItemStack, Recipe, RecipeDoc } from '../types';
import { applyLayout, syncGraph } from '../lib/model';

function out(id: string, item: string, amount: number): ItemStack {
  return { id, item, amount };
}

/**
 * 一张完整的示例生产网：从三种矿石出发，经过冶炼与加工，
 * 最终汇入「机械组件装配」。所有数值都是演示用的虚构数据。
 */
export function createSampleDoc(): RecipeDoc {
  const recipes: Recipe[] = [
    {
      id: 'r_iron_ore',
      title: '铁矿开采',
      building: '采矿机',
      duration: 4,
      inputs: [],
      outputs: [out('o_iron_ore', '铁矿石', 2)],
      note: '露天矿场。每批采出 2 块铁矿石，是整条产线的起点。',
      x: 0,
      y: 0,
    },
    {
      id: 'r_copper_ore',
      title: '铜矿开采',
      building: '采矿机',
      duration: 3,
      inputs: [],
      outputs: [out('o_copper_ore', '铜矿石', 2)],
      note: '铜矿脉开采，为电路板提供铜线原料。',
      x: 0,
      y: 360,
    },
    {
      id: 'r_coal',
      title: '煤炭开采',
      building: '采矿机',
      duration: 6,
      inputs: [],
      outputs: [out('o_coal', '煤炭', 2)],
      note: '高炉的还原剂，也是示例中唯一直接进入钢锭冶炼的矿物。',
      x: 0,
      y: -100,
    },
    {
      id: 'r_iron_plate',
      title: '铁板熔炼',
      building: '熔炼炉',
      duration: 4,
      inputs: [out('i_iron_ore', '铁矿石', 2)],
      outputs: [out('o_iron_plate', '铁板', 1)],
      note: '把铁矿石熔成铁板。铁板同时供给钢锭、齿轮和电路板三条支线。',
      x: 360,
      y: 30,
    },
    {
      id: 'r_copper_wire',
      title: '铜线拉制',
      building: '拉丝机',
      duration: 3,
      inputs: [out('i_copper_ore', '铜矿石', 1)],
      outputs: [out('o_copper_wire', '铜线', 2)],
      note: '将铜矿石拉成细铜线，每批产出 2 卷。',
      x: 360,
      y: 340,
    },
    {
      id: 'r_steel',
      title: '钢锭冶炼',
      building: '高炉',
      duration: 6,
      inputs: [out('i_iron_plate', '铁板', 2), out('i_coal', '煤炭', 1)],
      outputs: [out('o_steel_ingot', '钢锭', 1)],
      note: '铁板与煤炭在高温下还原成钢锭。',
      x: 720,
      y: 20,
    },
    {
      id: 'r_gear',
      title: '齿轮加工',
      building: '组装机',
      duration: 4,
      inputs: [out('i_iron_plate_gear', '铁板', 2)],
      outputs: [out('o_gear', '齿轮', 1)],
      note: '两块铁板冲压成一只精密齿轮。',
      x: 720,
      y: 310,
    },
    {
      id: 'r_circuit',
      title: '电路板蚀刻',
      building: '蚀刻机',
      duration: 5,
      inputs: [out('i_copper_wire', '铜线', 2), out('i_iron_plate_circuit', '铁板', 1)],
      outputs: [out('o_circuit', '电路板', 1)],
      note: '铜线走线与铁板基材压合，再蚀刻出电路。',
      x: 720,
      y: 600,
    },
    {
      id: 'r_module',
      title: '机械组件装配',
      building: '装配中心',
      duration: 8,
      inputs: [
        out('i_steel', '钢锭', 2),
        out('i_gear', '齿轮', 1),
        out('i_circuit', '电路板', 1),
      ],
      outputs: [out('o_module', '机械组件', 1)],
      note: '终端产品。三条支线在这里汇合，每批消耗钢锭、齿轮和电路板各若干。',
      x: 1080,
      y: 320,
    },
  ];

  const synced = syncGraph({
    name: '精密装配 · 示例',
    recipes,
    edges: [],
    items: [],
    buildings: [],
  });
  return applyLayout(synced).doc;
}
