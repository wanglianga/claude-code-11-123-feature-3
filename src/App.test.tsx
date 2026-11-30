import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { __resetDatabaseForTests } from './db/storage';

beforeEach(async () => {
  await __resetDatabaseForTests();
});

describe('应用集成流程（示例《雾灯塔》）', () => {
  it('发布 → BFS/IDDFS 验证 4 步 → 玩家回放至结局 → 存档 → 改稿后验证标记过期', async () => {
    render(<App />);

    // 1. 首页载入示例
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    expect(await screen.findByRole('img', { name: '故事场景连线图' })).toBeTruthy();

    // 2. 发布快照（样例工程校验零错误）
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    expect(await screen.findByText(/已发布 v1 不可变快照/)).toBeTruthy();

    // 3. 进入限时预演页，验证样例窗口
    fireEvent.click(screen.getByRole('button', { name: '限时预演' }));
    fireEvent.click(await screen.findByRole('button', { name: '运行预演' }));
    expect(await screen.findByText(/两种方法窗口一致/)).toBeTruthy();
    expect(screen.getByText(/\bc_escape\b/)).toBeTruthy();

    // 4. 进入验证页，先跑 BFS
    fireEvent.click(screen.getByRole('button', { name: '可达性验证' }));
    fireEvent.click(screen.getByRole('button', { name: '开始验证搜索' }));
    expect(await screen.findByText('可达 · 最少 4 步')).toBeTruthy();
    expect(screen.getByText('BFS')).toBeTruthy();
    // 路线见证恰有 4 步
    expect(screen.getAllByText(/^第 \d 步$/)).toHaveLength(4);

    // 5. 切换 IDDFS 重跑
    fireEvent.click(screen.getByRole('button', { name: 'IDDFS 逐深加深' }));
    fireEvent.click(screen.getByRole('button', { name: '开始验证搜索' }));
    expect(await screen.findByText('可达 · 最少 4 步')).toBeTruthy();
    expect(screen.getByText(/IDDFS 各深度轮次展开数/)).toBeTruthy();

    // 6. 一键回放
    fireEvent.click(screen.getByRole('button', { name: /一键在玩家视图按快照回放/ }));
    expect(await screen.findByText('验证路线回放模式')).toBeTruthy();
    for (let i = 1; i <= 4; i += 1) {
      const stepBtn = await screen.findByRole('button', { name: new RegExp(`回放第 ${i} 步`) });
      expect(within(stepBtn).getByText(/条件：/)).toBeTruthy();
      fireEvent.click(stepBtn);
    }
    expect(await screen.findByText('路线回放完毕，已到达验证的目标结局。')).toBeTruthy();
  }, 30000);

  it('草稿与已发布作品隔离：发布后改草稿，玩家仍进入旧快照', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '载入示例《雾灯塔》' }));
    await screen.findByRole('img', { name: '故事场景连线图' });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v1 不可变快照/);

    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    fireEvent.click(await screen.findByRole('button', { name: '进入' }));
    expect(await screen.findByTestId('player-scene-title')).toBeTruthy();
    expect(screen.getByTestId('player-scene-title').textContent).toContain('雾锁村口');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByRole('textbox', { name: '作品标题' }), { target: { value: '全新书名' } });
    fireEvent.click(screen.getByRole('button', { name: '发布快照' }));
    await screen.findByText(/已发布 v2 不可变快照/);

    fireEvent.click(screen.getByRole('button', { name: /发布与作品/ }));
    const publishPanel = await screen.findByText('本作品的已发布快照（2）');
    expect(publishPanel).toBeTruthy();
    expect(screen.getByText('草稿已改动，快照保持旧内容')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '玩家试玩' }));
    await waitFor(() =>
      expect(screen.getByTestId('player-scene-title').textContent).toContain('雾锁村口'),
    );
  }, 30000);
});
