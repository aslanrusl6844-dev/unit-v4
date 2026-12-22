-- Адреса доставки покупателя в аккаунте (только новые колонки).
ALTER TABLE "ShopCustomerProfile" ADD COLUMN "addresses" JSONB;
ALTER TABLE "ShopCustomerProfile" ADD COLUMN "selectedAddressId" TEXT;
