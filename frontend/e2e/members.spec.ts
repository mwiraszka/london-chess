import { Page, expect, test } from './fixtures';
import {
  ADMIN,
  CITY_CHAMPION,
  INACTIVE_MEMBER,
  OTHER_MEMBERS,
  PROFILE_MEMBER,
  RIVAL_MEMBER,
  TIED_RATING,
} from './seed';
import { flipSwitch } from './switches';
import { bodyRows } from './tables';

function memberRows(page: Page) {
  return bodyRows(page.getByRole('table', { name: 'Members' }));
}

function memberRow(page: Page, firstName: string, lastName: string) {
  return memberRows(page).filter({ hasText: `${firstName} ${lastName}` });
}

async function search(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Search' }).fill(text);
}

test.describe('members', () => {
  test('ranks active members by rating', async ({ page }) => {
    await page.goto('/members');

    await expect(memberRows(page).first()).toContainText(
      `${CITY_CHAMPION.firstName} ${CITY_CHAMPION.lastName}`,
    );
    await expect(
      memberRow(page, INACTIVE_MEMBER.firstName, INACTIVE_MEMBER.lastName),
    ).toHaveCount(0);
    await expect(page.locator('ea-paginator')).toContainText(/1–\d+ of \d+/);
  });

  test('pages through the members', async ({ page }) => {
    await page.goto('/members');
    await page.getByRole('combobox', { name: 'Rows per page:' }).selectOption('10');
    await expect(memberRows(page)).toHaveCount(10);
    const firstPage = await memberRows(page).allTextContents();

    await page.getByRole('button', { name: 'Go to page 2' }).click();

    await expect(page.locator('ea-paginator')).toContainText(/11–\d+ of \d+/);
    await expect(memberRows(page).first()).not.toHaveText(firstPage[0]);
  });

  test('lists members who share a rating once each across pages', async ({ page }) => {
    const tied = OTHER_MEMBERS.filter(member => member.rating === TIED_RATING).map(
      member => `${member.firstName} ${member.lastName}`,
    );
    const tiedRows = (rows: string[]) =>
      rows.filter(row => tied.some(name => row.includes(name)));
    const placeholders = page
      .getByRole('table', { name: 'Members' })
      .locator('.ea-data-table__row--placeholder');
    const membersPage = (number: number) =>
      page.waitForResponse(
        response =>
          response.url().includes('/public/members?') &&
          response.url().includes(`page=${number}&pageSize=10`),
      );
    await page.goto('/members');
    const firstResponse = membersPage(1);
    await page.getByRole('combobox', { name: 'Rows per page:' }).selectOption('10');
    await firstResponse;
    await expect(placeholders).toHaveCount(0);
    await expect(memberRows(page)).toHaveCount(10);
    const firstPage = await memberRows(page).allTextContents();
    const secondResponse = membersPage(2);

    await page.getByRole('button', { name: 'Go to page 2' }).click();

    await secondResponse;
    await expect(placeholders).toHaveCount(0);
    await expect(memberRows(page).first()).not.toHaveText(firstPage[0]);
    const secondPage = await memberRows(page).allTextContents();
    expect(tiedRows(firstPage)).not.toHaveLength(0);
    expect(tiedRows(secondPage)).not.toHaveLength(0);
    for (const name of tied) {
      expect(
        [...firstPage, ...secondPage].filter(row => row.includes(name)),
      ).toHaveLength(1);
    }
  });

  test('finds members by name and city', async ({ page }) => {
    await page.goto('/members');

    await search(page, PROFILE_MEMBER.lastName);

    await expect(memberRows(page)).toHaveCount(1);
    await expect(memberRows(page)).toContainText(PROFILE_MEMBER.city);

    await search(page, PROFILE_MEMBER.city);

    await expect(memberRows(page)).toHaveCount(1);
    await expect(memberRows(page)).toContainText(PROFILE_MEMBER.lastName);
  });

  test('includes inactive members once asked to', async ({ page }) => {
    await page.goto('/members');
    await search(page, INACTIVE_MEMBER.lastName);
    await expect(page.getByText('No members match these filters.')).toBeVisible();

    await flipSwitch(page, 'Show inactive members');

    await expect(
      memberRow(page, INACTIVE_MEMBER.firstName, INACTIVE_MEMBER.lastName),
    ).toHaveCount(1);

    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await flipSwitch(page, 'Show inactive members');

    await expect(page.getByRole('textbox', { name: 'Search' })).toHaveValue('');
    await expect(
      memberRow(page, INACTIVE_MEMBER.firstName, INACTIVE_MEMBER.lastName),
    ).toHaveCount(0);
  });

  test('sorts members by name', async ({ page }) => {
    await page.goto('/members');

    await page.getByRole('button', { name: 'Name', exact: true }).click();

    const [first] = [
      ...[...OTHER_MEMBERS, ADMIN, PROFILE_MEMBER, RIVAL_MEMBER]
        .filter(member => member.isActive)
        .map(member => member.lastName),
      CITY_CHAMPION.lastName,
    ].sort((a, b) => a.localeCompare(b));
    await expect(memberRows(page).first()).toContainText(first);
  });

  test('shows how each rating moved over twelve months, and sorts by it', async ({
    page,
  }) => {
    const heading = page.getByRole('columnheader', { name: '12-month change' });
    const change = (key: string) => {
      const { firstName, lastName } = [RIVAL_MEMBER, ...OTHER_MEMBERS].find(
        member => member.key === key,
      )!;
      return memberRow(page, firstName, lastName).locator('.members__rating-change');
    };
    await page.goto('/members');

    await expect(change('brennan')).toHaveText('+62');
    await expect(change('rowan')).toHaveText('\u221221');
    await expect(change('okafor')).toHaveText('0');
    await expect(
      memberRow(page, CITY_CHAMPION.firstName, CITY_CHAMPION.lastName).getByText('-', {
        exact: true,
      }),
    ).toBeVisible();

    const symbolEdges = await memberRows(page)
      .locator('.members__rating-change-icon')
      .evaluateAll(icons =>
        icons.map(icon => Math.round(icon.getBoundingClientRect().left)),
      );
    expect(symbolEdges.length).toBeGreaterThan(2);
    expect(new Set(symbolEdges).size).toBe(1);

    await heading.getByText('12M').hover();

    await expect(page.getByRole('tooltip')).toHaveText('12-month change');

    await heading.getByRole('button').click();

    await expect(heading).toHaveAttribute('aria-sort', 'descending');
    await expect(memberRows(page).first()).toContainText('+62');

    await heading.getByRole('button').click();

    await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    await expect(memberRows(page).first()).toContainText('\u221221');
  });

  for (const [viewport, size] of [
    ['desktop', { width: 1280, height: 800 }],
    ['phone', { width: 390, height: 844 }],
  ] as const) {
    test(`keeps every column in place as the 12-month change is sorted on a ${viewport}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const table = page.getByRole('table', { name: 'Members' });
      const placeholders = table.locator('.ea-data-table__row--placeholder');
      const columns = () =>
        table.getByRole('columnheader').evaluateAll(cells =>
          cells.map(cell => {
            const { left, width } = cell.getBoundingClientRect();
            return [left, width];
          }),
        );
      await page.goto('/members');
      await expect(memberRows(page).first()).toContainText(CITY_CHAMPION.lastName);
      const sort = table
        .getByRole('columnheader', { name: '12-month change' })
        .getByRole('button');
      await sort.scrollIntoViewIfNeeded();
      const before = await columns();

      for (const first of ['+62', '\u221221']) {
        await sort.click();
        await expect(memberRows(page).first()).toContainText(first);
        await expect(placeholders).toHaveCount(0);

        expect(await columns()).toEqual(before);
      }
    });
  }

  test('links members with a profile to it', async ({ page }) => {
    await page.goto('/members');

    await memberRow(page, PROFILE_MEMBER.firstName, PROFILE_MEMBER.lastName)
      .getByRole('link')
      .first()
      .click();

    await expect(page).toHaveURL(new RegExp(`/members/${PROFILE_MEMBER.number}$`));
  });
});
