import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import { __resetDatabaseForTests } from '../db/storage';

beforeEach(async () => {
  await __resetDatabaseForTests();
});

async function loadAndPublish() {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
  await screen.findByRole('img', { name: '故事场景连线图' });
  fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
  await screen.findByText(/已发布 v1 不可变快照/);
}

describe('限时场景预演界面', () => {
  it('预演 160ms：展示窗口 [40,70) 与 [100,140)，点窗口可启动对应时刻试玩', async () => {
    await loadAndPublish();
    fireEvent.click(screen.getByRole('button', { name: '限时预演' }));
    fireEvent.click(await screen.findByRole('button', { name: '运行预演' }));

    expect(await screen.findByText(/两种方法窗口一致/)).toBeTruthy();
    expect(screen.getByText(/逐毫秒检查 160 个时点/)).toBeTruthy();
    expect(screen.getByText(/6 段 · 边界 0、20、40、70、100、140、160/)).toBeTruthy();
    expect(screen.getByText(/3 次执行/)).toBeTruthy();

    const ranges = screen.getAllByTestId('range-c_escape').map((n) => n.textContent);
    expect(ranges).toEqual(['可执行 [40, 70)', '可执行 [100, 140)']);

    // 点 “从 40ms 启动试玩” → 玩家视图进入断桥且时钟停在 40ms
    fireEvent.click(screen.getByRole('button', { name: '从 40ms 启动试玩' }));
    const clock = await screen.findByTestId('timed-clock');
    expect(clock.textContent).toContain('40 / 160 ms');
    // 40ms 处钥匙已授予，可逃离
    expect(await screen.findByTestId('choice-btn-c_escape')).toBeTruthy();
  }, 40000);

  it('修改事件期限后旧预演立即失效并要求重跑', async () => {
    await loadAndPublish();
    fireEvent.click(screen.getByRole('button', { name: '限时预演' }));
    fireEvent.click(await screen.findByRole('button', { name: '运行预演' }));
    await screen.findByText(/两种方法窗口一致/);
    expect(screen.queryByText(/下方结果已失效/)).toBeNull();

    // 把第 1 次授予从 40ms 改到 30ms
    const atInput = screen.getByRole('spinbutton', { name: '事件期限-ev_grant_1' });
    fireEvent.change(atInput, { target: { value: '30' } });
    expect(await screen.findByText(/下方结果已失效/)).toBeTruthy();

    // 重跑后窗口起点变为 30ms
    fireEvent.click(screen.getByRole('button', { name: '运行预演' }));
    await waitFor(() => {
      const ranges = screen.getAllByTestId('range-c_escape').map((n) => n.textContent);
      expect(ranges).toEqual(['可执行 [30, 70)', '可执行 [100, 140)']);
    });
  }, 40000);

  it('查看不可选原因（70–100 空档不得被填成可逃离）', async () => {
    await loadAndPublish();
    fireEvent.click(screen.getByRole('button', { name: '限时预演' }));
    fireEvent.click(await screen.findByRole('button', { name: '运行预演' }));
    await screen.findByText(/两种方法窗口一致/);
    // 两个可执行窗口之间存在 70-100 的不可选段
    const card = screen.getByTestId('choice-c_escape').closest('.card')!;
    expect(card.textContent).toContain('[70, 100)');
    expect(card.textContent).toContain('condition-false');
  }, 40000);
});
