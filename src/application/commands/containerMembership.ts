/**
 * 容器成员落定（R3）的共享辅助：命令层与 UI 层使用同一过滤语义。
 *
 * settleContainerMembership 对“当前不可参与判定”的对象（隐藏卡片 / 隐藏类型的卡片）
 * 会按 owner=null 处理，即从所有容器移除成员引用；因此在落定前必须把这些对象从
 * targets 中剔除——隐藏不改变成员关系（成员引用保留）。
 */
import { settleContainerMembership, type ContainerMemberTargets } from '../../loom/document';
import {
  isElementVisibleOnSheet,
  isTypeVisibleOnSheet,
  type EditorSnapshot,
} from '../../loom/types';

/**
 * 在给定快照的指定页上做 R3 落定：
 * - 仅保留当前页可见类型、可见卡片作为 elements targets；
 * - 表格 / 文本框 / 形状 targets 原样交给模型（存在性由模型判断）；
 * - 无任何有效 targets 或页不存在时返回原快照。
 */
export function settleMembershipOnSheet(
  state: EditorSnapshot,
  sheetId: string,
  targets: ContainerMemberTargets,
): EditorSnapshot {
  const sheet = state.layout.sheets.find((item) => item.id === sheetId);
  if (!sheet) return state;
  const elements = (targets.elements ?? []).filter(
    (ref) => isTypeVisibleOnSheet(sheet, ref.type) && isElementVisibleOnSheet(sheet, ref),
  );
  if (
    !elements.length &&
    !targets.tableIds?.length &&
    !targets.textBoxIds?.length &&
    !targets.shapeIds?.length
  ) {
    return state;
  }
  return settleContainerMembership(state, sheetId, { ...targets, elements });
}
