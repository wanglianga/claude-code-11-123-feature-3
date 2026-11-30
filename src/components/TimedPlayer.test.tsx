import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import { __resetDatabaseForTests } from '../db/storage';

beforeEach(async () => {
  await __resetDatabaseForTests();
});

async function openBridgeSnapshot() {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
  await screen.findByRole('img', { name: '故事场景连线图' });
  fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
  await screen.findByText(/已发布 v1 不可变快照/);
}

describe('限时场景玩家试玩（断桥）', () => {
  it('进入断桥即开始计时：暂停不增长、推进按事件顺序、40ms 后可逃离', async () => {
    await openBridgeSnapshot();
    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    // 村口 → 走向断桥
    fireEvent.click(screen.getByRole('button', { name: /冲向吱呀作响的断桥/ }));

    // 进入断桥：限时时钟出现，0/160
    const clock = await screen.findByTestId('timed-clock');
    expect(clock.textContent).toContain('0 / 160 ms');

    // 此时不可逃离：0ms 尚未到开放时刻 20ms，且此时也没有钥匙
    expect(screen.queryByTestId('choice-btn-c_escape')).toBeNull();
    expect(screen.getByTestId('blocked-c_escape').textContent).toContain('尚未开放');

    // 暂停后推进不增长
    fireEvent.click(screen.getByTestId('pause-toggle'));
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByTestId('timed-clock').textContent).toContain('0 / 160 ms');

    // 恢复并推进 40ms：执行授予事件，逃离变可点
    fireEvent.click(screen.getByTestId('pause-toggle'));
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByText(/逻辑时钟推进：执行了 钥匙被弹回你手中/)).toBeTruthy();
    expect(screen.getByTestId('timed-clock').textContent).toContain('40 / 160 ms');
    const escapeBtn = await screen.findByTestId('choice-btn-c_escape');
    expect(escapeBtn.textContent).toContain('开放窗口 [20, 140)');

    // 再推进 40ms（到 80ms）：70ms 收回、钥匙消失，逃离重新不可点
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByTestId('timed-clock').textContent).toContain('80 / 160 ms');
    expect(screen.queryByTestId('choice-btn-c_escape')).toBeNull();
    expect(screen.getByTestId('blocked-c_escape').textContent).toContain('条件不成立');

    // 推进到 120ms：100ms 再授予，逃离又可点；此时点击应进入结局
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByTestId('timed-clock').textContent).toContain('120 / 160 ms');
    fireEvent.click(await screen.findByTestId('choice-btn-c_escape'));
    await waitFor(() =>
      expect(screen.getByTestId('player-scene-title').textContent).toContain('桥的另一端'),
    );
  }, 40000);

  it('存档保留剩余时间与代次：读档不重新赠送完整倒计时', async () => {
    await openBridgeSnapshot();
    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    fireEvent.click(screen.getByRole('button', { name: /冲向吱呀作响的断桥/ }));
    await screen.findByTestId('timed-clock');

    // 推进到 80ms 后存档
    fireEvent.click(screen.getByTestId('advance-40'));
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByTestId('timed-clock').textContent).toContain('80 / 160 ms');
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    await screen.findByText(/进度已保存/);
    // 存档列表显示剩余 80ms
    expect(await screen.findByText(/剩余 80ms/)).toBeTruthy();

    // 重新开始回到村口，再读档 → 回到断桥 80ms（剩余 80ms，不是 160）
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }));
    const loadBtn = await screen.findByRole('button', { name: '读取' });
    fireEvent.click(loadBtn);
    await waitFor(() =>
      expect(screen.getByTestId('timed-clock').textContent).toContain('80 / 160 ms'),
    );
  }, 40000);

  it('离开后重入另开代次：计时归零、钥匙清空，旧通知不扣新场景物品', async () => {
    await openBridgeSnapshot();
    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    fireEvent.click(screen.getByRole('button', { name: /冲向吱呀作响的断桥/ }));
    await screen.findByTestId('timed-clock');
    // 推进到 40ms，拿到钥匙
    fireEvent.click(screen.getByTestId('advance-40'));
    expect(screen.getByTestId('timed-clock').textContent).toContain('40 / 160 ms');

    // 重新开始（离开）再进入 → 新代次、时钟归零、无钥匙、无不可选原因外的旧物
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }));
    fireEvent.click(screen.getByRole('button', { name: /冲向吱呀作响的断桥/ }));
    const clock = await screen.findByTestId('timed-clock');
    expect(clock.textContent).toContain('0 / 160 ms');
    expect(clock.textContent).toContain('代次 #');
    // 进入后无钥匙：逃离不可选
    expect(screen.queryByTestId('choice-btn-c_escape')).toBeNull();
  }, 40000);
});
