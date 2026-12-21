# PredictAsiaX для TradeJS

Плагин сохраняет котировки одного проверенного исхода и позволяет повторить
наблюдения без сети. Версия 0.1.0 поддерживает только режим `observe`.
Она не размещает заявки, не подписывает запросы и не передаёт данные в AI Gate.
При показе цен укажите источник [PredictAsiaX](https://predictasiax.com/).
Перед сбором проверьте [условия API](https://docs.predictasiax.com/api-terms),
включая региональные ограничения и правила хранения.

## Установка локальной версии

Нужны Node.js 24, Yarn 4, PostgreSQL и сборка TradeJS с поддержкой
`CollectorIO.supportsPathId`. В старых сборках сборщик не умеет подставлять
идентификатор рынка в адрес запроса. Одного обновления пакета типов недостаточно.

В каталоге плагина выполните следующие команды.

```sh
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-predictasiax-0.1.0.tgz
```

В тестовом проекте выполните `yarn add @tradejs/plugin-predictasiax@file:../tradejs-plugin-predictasiax/tradejs-plugin-predictasiax-0.1.0.tgz`.
Зарегистрируйте пакет в `tradejs.config.ts`. Выберите постоянное имя архива,
уникальное для проекта и лицензии.

```ts
import { defineConfig } from '@tradejs/core/config';
import { basePreset } from '@tradejs/base';

export default defineConfig(basePreset, {
  dataProviders: ['@tradejs/plugin-predictasiax'],
  dataProviderScope: 'pax-observations',
});
```

## Выбор исхода

Возьмите объект `data.market` из ответа `GET https://api.predictasiax.com/v1/markets/{id}`.
Для общего каталога может потребоваться ключ. Плагин по идентификатору читает
карточку рынка, [стакан](https://docs.predictasiax.com/market-makers#book),
историю цен и свечи без учётных данных.

В примере проект передаёт событие, карточку рынка, проверенный текст правил и
остаток запросов для этой связи. Время указано в миллисекундах UTC.
Задайте время события отдельно от закрытия рынка. Наблюдение заканчивается
на более ранней из этих границ, не включая её. Плагин сверяет идентификатор,
вопрос и время закрытия. В карточке нет полного текста правил. Проверяйте его
вручную и увеличивайте `version` при изменениях. Сохраняйте фактическое время
подтверждения связи.

```ts
import {
  createObserveInputs,
  hashRules,
  planCollection,
  type Link,
} from '@tradejs/plugin-predictasiax';

const link: Link = {
  eventId: event.id,
  marketId: market.id,
  side: 'Yes',
  question: market.question,
  rulesHash: await hashRules(market.question, reviewedRules),
  version: 1,
  validFrom: event.windowStart,
  confirmedAt: event.verifiedAt,
  eventAt: event.cutoff,
  closesAt: market.closes_at_ms,
};
const dataInputs = createObserveInputs(link, {
  reconstructionDelayMs: 60_000,
  candleInterval: '1h',
});
const job = planCollection(link, Date.now(), ledger);
```

Укажите `dataInputs` в настройках стратегии. Для сбора только котировок
вызовите `createObserveInputs(link)`. Если вы выбрали вопрос задним числом,
задайте `historical: true` и явную задержку. Тогда доступны только восстановленные данные.

## Сбор и проверка

Регистрация не запускает сбор. Вызывайте планировщик раз в минуту с
`ledger = { remaining, lastSlot }`. В начале задайте `lastSlot: null`.
Если получено задание, сохраните номер минуты и спишите бюджет запросов до
отправки. В примере функция проекта `reserve` выполняет обе операции атомарно
и прерывает запуск при повторе или нехватке бюджета. На опрос отводится
от двух до четырёх запросов с учётом повторов.

```ts
import { collectProvider } from '@tradejs/node/dataProviders';

if (job) {
  await reserve(job.slot, job.maxRequests);
  const report = await collectProvider({
    ...job,
    projectRoot: process.cwd(),
    signal: AbortSignal.timeout(60_000),
  });
  console.log(report.snapshot);
}
```

Для запуска через `yarn exec tradejs data:sync` передайте поля задания
в `--dataset`, `--subjects global`, `--from`, `--to`, `--maxRequests`
и `--params` (значение `job.params` в JSON). Для каждого исторического ряда
выполните `data:backfill` с его именем, параметрами и нужным периодом.
Заложите один запрос на проверку рынка и по одному на каждую тысячу свечей,
плюс запас на повторы. Большие периоды разделите на части с учётом лимита архива.

Результат доступен в `decision.inputs`. При покупке по 0,59 и продаже
по 0,61 середина равна 60%, а разница составляет два процентных пункта.

| Набор                         | Содержание                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `predictasiax.outcomeQuotes`  | Лучшие цены и объёмы учитывают заявки по обоим исходам. Рассчитываются середина, разница и изменение середины за час. Без подходящего снимка час назад изменение равно `null`. При отсутствии одной стороны, пересечении цен или устаревании середина недоступна. Пределы по умолчанию составляют 120 секунд и пять процентных пунктов. |
| `predictasiax.outcomeHistory` | Отдельные точки цены за последние 90 дней или меньший срок. Значение площадки трактуется как цена YES. Для NO оно вычитается из единицы. Точка доступна одну минуту после задержки.                                                                                                                                                     |
| `predictasiax.outcomeCandles` | Закрытые свечи по UTC, цены в процентах, объём в долях и USDT, число сделок. Перенос предыдущей цены без сделок отмечен `carriedForward`. Интервалы — `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`.                                                                                                                                       |

Для восстановленных данных задайте `diagnostic: true` в параметрах чтения
TradeJS. Задержка отсчитывается от времени точки или конца свечи. История
не восполняет пропуски стакана. Проверьте версии и исключения через
`data:coverage` без `--params` и `--maxRequests`. Для повтора сохраните
снимок и параметры входов. Чтобы отключить наблюдение, остановите опрос
и удалите входы из настроек стратегии.

## Проверка архива

Выполните тест в проекте с локальными настройками PostgreSQL в `.env`.
Он устанавливает архив без сети, использует временные таблицы и искусственные
ответы HTTP, затем сверяет повтор. Для совместной проверки укажите путь к
собранному плагину Polymarket в `POLYMARKET_PACKAGE_ROOT`.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
export PREDICTASIAX_TARBALL=/path/to/tradejs-plugin-predictasiax-0.1.0.tgz
node --env-file=.env --test ../tradejs-plugin-predictasiax/test/archive.integration.mjs
```
